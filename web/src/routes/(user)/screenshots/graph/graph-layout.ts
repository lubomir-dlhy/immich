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

export type PositionedNode = ScreenshotGraphNode & SimulationNodeDatum & { x: number; y: number };
export type PositionedLink = SimulationLinkDatum<PositionedNode> & { source: PositionedNode; target: PositionedNode };

const largeGraphSize = 1000;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));

export class GraphLayout {
  nodes: PositionedNode[] = [];
  links: PositionedLink[] = [];

  private nodesById = new Map<string, PositionedNode>();
  private structure = '';

  private linkForce = forceLink<PositionedNode, PositionedLink>([])
    .distance(({ source, target }) => source.radius + target.radius + (source.type === 'topic' ? 110 : 14))
    .strength(({ source }) => (source.type === 'topic' ? 0.5 : 0.35));

  private collideForce = forceCollide<PositionedNode>(({ type, radius }) => radius + (type === 'topic' ? 8 : 2.5));

  private simulation = forceSimulation<PositionedNode>([])
    .force('link', this.linkForce)
    .force(
      'charge',
      forceManyBody<PositionedNode>().strength((node) => (node.type === 'topic' ? -500 - node.count * 6 : -14)),
    )
    .force('collide', this.collideForce)
    .force('label', (alpha) => this.clearLabels(alpha))
    .force('x', forceX<PositionedNode>().strength(0.035))
    .force('y', forceY<PositionedNode>().strength(0.05))
    .alphaDecay(0.035)
    .stop();

  private clearLabels(alpha: number) {
    for (const { source, target } of this.links) {
      if (source.type !== 'screenshot' || target.type !== 'topic') {
        continue;
      }
      const labelBottom = target.radius + 30;
      const labelHalfWidth = 16 + target.name.length * 3.6;
      const offset = source.y - target.y;
      if (offset > 0 && offset < labelBottom && Math.abs(source.x - target.x) < labelHalfWidth) {
        source.vy = (source.vy ?? 0) + (labelBottom - offset) * alpha;
      }
    }
  }

  get isSettling() {
    return this.simulation.alpha() > this.simulation.alphaMin();
  }

  update(graph: ScreenshotGraph) {
    const previous = this.nodesById;
    const targetIds = new Map(graph.links.map(({ source, target }) => [source, target]));

    this.nodesById = new Map();
    this.nodes = graph.nodes.map((node, index) => {
      const { x, y, vx, vy } = previous.get(node.id) ?? {};
      const anchor = this.nodesById.get(targetIds.get(node.id) ?? '');
      const distance = anchor ? anchor.radius + 20 : 40 * Math.sqrt(index + 0.5);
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
    }));

    this.collideForce.iterations(this.nodes.length > largeGraphSize ? 1 : 2);
    this.simulation.nodes(this.nodes);
    this.linkForce.links(this.links);

    const structure = JSON.stringify([graph.nodes.map(({ id }) => id), graph.links]);
    if (structure !== this.structure) {
      this.structure = structure;
      this.simulation.alpha(previous.size === 0 ? 1 : 0.4);
    }
  }

  tick() {
    this.simulation.tick();
  }

  settle(budgetMs: number) {
    const deadline = performance.now() + budgetMs;
    while (this.isSettling && performance.now() < deadline) {
      this.tick();
    }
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
    this.simulation.alpha(0.3);
  }

  get(id = '') {
    return this.nodesById.get(id);
  }

  findTopic(x: number, y: number, tolerance: number) {
    return this.nodes.find(
      (node) => node.type === 'topic' && Math.hypot(node.x - x, node.y - y) <= node.radius + tolerance,
    );
  }

  find(x: number, y: number, tolerance: number) {
    return this.nodes.findLast((node) => Math.hypot(node.x - x, node.y - y) <= node.radius + tolerance);
  }
}
