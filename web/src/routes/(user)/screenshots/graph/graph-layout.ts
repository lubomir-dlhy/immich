import type { ScreenshotGraph, ScreenshotGraphNode } from '#lib/utils/screenshot-graph.ts';
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import { groupBy } from 'lodash-es';

export type PositionedNode = ScreenshotGraphNode & SimulationNodeDatum & { x: number; y: number };
export type PositionedLink = SimulationLinkDatum<PositionedNode> & {
  source: PositionedNode;
  target: PositionedNode;
  isSecondary: boolean;
};

type Offset = { x: number; y: number };
type Slot = Offset & { anchor: PositionedNode };
type HitTest = (node: PositionedNode, distance: number) => boolean;

const goldenAngle = Math.PI * (3 - Math.sqrt(5));
const clusterSpacing = 12;
const ringSpacing = 22;
const slotEasing = 0.25;

const getClusterOffsets = (count: number): Offset[] =>
  Array.from({ length: count }, (_, index) => {
    const distance = clusterSpacing * Math.sqrt(index + 0.5);
    return { x: Math.cos(index * goldenAngle) * distance, y: Math.sin(index * goldenAngle) * distance };
  });

const getRingOffsets = (count: number, radius: number, labelLength: number): Offset[] => {
  const labelBottom = radius + 30;
  const labelHalfWidth = 16 + labelLength * 3.6;
  const offsets: Offset[] = [];
  for (let distance = radius + 18; offsets.length < count; distance += ringSpacing) {
    const capacity = Math.floor((2 * Math.PI * distance) / ringSpacing);
    const ring = Array.from({ length: capacity }, (_, index) => {
      const angle = (index / capacity) * 2 * Math.PI - Math.PI / 2;
      return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance };
    }).filter(({ x, y }) => y < 0 || y > labelBottom || Math.abs(x) > labelHalfWidth);
    const missing = count - offsets.length;
    offsets.push(
      ...(ring.length <= missing
        ? ring
        : Array.from({ length: missing }, (_, index) => ring[Math.floor((index * ring.length) / missing)])),
    );
  }
  return offsets;
};

export class GraphLayout {
  nodes: PositionedNode[] = [];
  links: PositionedLink[] = [];

  private nodesById = new Map<string, PositionedNode>();
  private parentIds = new Map<string, string>();
  private slots = new Map<PositionedNode, Slot>();
  private territories = new Map<string, number>();
  private regions = new Map<string, number>();
  private structure = '';

  private linkForce = forceLink<PositionedNode, PositionedLink>([])
    .distance(({ source, target }) =>
      source.type === 'cluster'
        ? this.getTerritory(target) + source.radius + 8
        : this.getRegion(target) + this.getRegion(source),
    )
    .strength(({ source }) => (source.type === 'cluster' ? 0.7 : 0.3));

  private territoryForce = forceCollide<PositionedNode>((node) => this.getTerritory(node) + 4)
    .strength(0.9)
    .iterations(3);
  private regionForce = forceCollide<PositionedNode>((node) => this.getRegion(node) + 10).strength(0.5);

  private simulation = forceSimulation<PositionedNode>([])
    .force('link', this.linkForce)
    .force(
      'charge',
      forceManyBody<PositionedNode>().strength((node) => (node.type === 'cluster' ? -60 : -200)),
    )
    .force('territory', this.territoryForce)
    .force('region', () => this.regionForce(1))
    .force('x', forceX<PositionedNode>().strength(0.04))
    .force('y', forceY<PositionedNode>().strength(0.05))
    .alphaDecay(0.035)
    .stop();

  private getTerritory({ id, radius }: PositionedNode) {
    return this.territories.get(id) ?? radius;
  }

  private getRegion({ id, radius }: PositionedNode) {
    return this.regions.get(id) ?? radius;
  }

  get isSettling() {
    return this.simulation.alpha() > this.simulation.alphaMin();
  }

  update(graph: ScreenshotGraph) {
    const previous = this.nodesById;
    this.parentIds = new Map();
    for (const { source, target } of graph.links) {
      if (!this.parentIds.has(source)) {
        this.parentIds.set(source, target);
      }
    }

    this.nodesById = new Map();
    this.nodes = graph.nodes.map((node, index) => {
      const { x, y, vx, vy } = previous.get(node.id) ?? {};
      const anchor = this.nodesById.get(this.parentIds.get(node.id) ?? '');
      const distance = anchor ? anchor.radius + 20 : 60 * Math.sqrt(index + 0.5);
      const positioned: PositionedNode = {
        ...node,
        x: x ?? (anchor?.x ?? 0) + Math.cos(index * goldenAngle) * distance,
        y: y ?? (anchor?.y ?? 0) + Math.sin(index * goldenAngle) * distance,
        vx,
        vy,
      };
      this.nodesById.set(node.id, positioned);
      return positioned;
    });
    this.links = graph.links.map(({ source, target }) => ({
      source: this.nodesById.get(source)!,
      target: this.nodesById.get(target)!,
      isSecondary: this.parentIds.get(source) !== target,
    }));

    this.assignSlots();
    const groups = this.nodes.filter(({ type }) => type !== 'screenshot');
    this.simulation.nodes(groups);
    this.linkForce.links(this.links.filter(({ source }) => source.type !== 'screenshot'));
    this.regionForce.initialize?.(
      groups.filter(({ type }) => type === 'topic'),
      Math.random,
    );

    const structure = JSON.stringify([graph.nodes.map(({ id }) => id), graph.links]);
    if (structure !== this.structure) {
      this.structure = structure;
      this.simulation.alpha(previous.size === 0 ? 1 : 0.4);
    }
  }

  private assignSlots() {
    const children = groupBy(
      this.nodes.filter(({ id }) => this.parentIds.has(id)),
      ({ id }) => this.parentIds.get(id),
    );
    this.slots = new Map();
    this.territories = new Map();
    this.regions = new Map();

    for (const anchor of this.nodes) {
      if (anchor.type === 'screenshot') {
        continue;
      }
      const members = (children[anchor.id] ?? []).filter(({ type }) => type === 'screenshot');
      const offsets =
        anchor.type === 'cluster'
          ? getClusterOffsets(members.length)
          : getRingOffsets(members.length, anchor.radius, anchor.name.length);
      for (const [index, member] of members.entries()) {
        this.slots.set(member, { anchor, ...offsets[index] });
      }
      if (anchor.type !== 'topic') {
        continue;
      }
      const clusters = (children[anchor.id] ?? []).filter(({ type }) => type === 'cluster');
      const last = offsets.at(-1);
      const territory = (last ? Math.hypot(last.x, last.y) : anchor.radius) + 14;
      const clusterArea = clusters.reduce((area, { radius }) => area + (radius + 6) ** 2, 0);
      this.territories.set(anchor.id, territory);
      this.regions.set(anchor.id, Math.sqrt(territory ** 2 + clusterArea * 1.35));
    }
  }

  private followSlots(easing: number) {
    for (const [node, { anchor, x, y }] of this.slots) {
      node.x += (anchor.x + x - node.x) * easing;
      node.y += (anchor.y + y - node.y) * easing;
    }
  }

  tick() {
    this.simulation.tick();
    this.followSlots(this.isSettling ? slotEasing : 1);
  }

  settle(budgetMs: number) {
    const deadline = performance.now() + budgetMs;
    while (this.isSettling && performance.now() < deadline) {
      this.simulation.tick();
    }
    this.followSlots(1);
  }

  stop() {
    this.simulation.alpha(0);
  }

  drag(node: PositionedNode, x: number, y: number) {
    node.fx = x;
    node.fy = y;
    this.simulation.alpha(Math.max(this.simulation.alpha(), 0.25));
  }

  release(node: PositionedNode) {
    node.fx = null;
    node.fy = null;
  }

  carry(node: PositionedNode, x: number, y: number) {
    this.stop();
    node.x = x;
    node.y = y;
  }

  reheat() {
    this.simulation.alpha(0.1);
  }

  get(id = '') {
    return this.nodesById.get(id);
  }

  getParent({ id }: PositionedNode) {
    return this.get(this.parentIds.get(id));
  }

  isWithin(node: PositionedNode, id: string) {
    for (let current: PositionedNode | undefined = node; current; current = this.getParent(current)) {
      if (current.id === id) {
        return true;
      }
    }
    return false;
  }

  findTopic(x: number, y: number, isHit: HitTest) {
    return this.nodes.find((node) => node.type === 'topic' && isHit(node, Math.hypot(node.x - x, node.y - y)));
  }

  find(x: number, y: number, isHit: HitTest) {
    return this.nodes.findLast((node) => isHit(node, Math.hypot(node.x - x, node.y - y)));
  }
}
