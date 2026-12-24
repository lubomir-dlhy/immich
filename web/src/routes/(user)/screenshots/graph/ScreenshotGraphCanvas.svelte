<script lang="ts">
  import {
    getRelatedNodeIds,
    screenshotStateColors,
    type ScreenshotGraph,
    type ScreenshotGraphItemNode,
    type ScreenshotGraphNode,
    type TopicGraphNode,
  } from '#lib/utils/screenshot-graph.ts';
  import { Theme, themeManager } from '@immich/ui';
  import { select } from 'd3-selection';
  import { zoom, zoomIdentity, type ZoomTransform } from 'd3-zoom';
  import { groupBy } from 'lodash-es';
  import { onMount, untrack, type Snippet } from 'svelte';
  import { prefersReducedMotion } from 'svelte/motion';
  import { fade } from 'svelte/transition';
  import { GraphLayout, type PositionedNode } from './graph-layout.ts';
  import { ThumbnailCache } from './thumbnail-cache.ts';

  type Props = {
    graph: ScreenshotGraph;
    selectedId?: string;
    highlightedIds?: ReadonlySet<string>;
    peekedId?: string;
    preview: Snippet<[ScreenshotGraphNode]>;
    getDropLabel: (assetId: string, topicId: string) => string | undefined;
    onDrop: (assetId: string, topicId: string) => void;
    label: string;
    onSelect: (id?: string) => void;
    onOpen: (assetId: string) => void;
  };

  type Point = { x: number; y: number };
  type Pressed = { node?: PositionedNode; start: Point; moved: boolean };
  type Carried = { node: PositionedNode; point: Point; target?: { id: string; label: string } };
  type Box = { left: number; right: number; top: number; bottom: number };

  const { graph, selectedId, highlightedIds, peekedId, preview, label, getDropLabel, onDrop, onSelect, onOpen }: Props =
    $props();

  const minScale = 0.05;
  const maxScale = 14;
  const clickTolerance = 5;
  const thumbnailMinRadius = 8;
  const legibleScale = 2.2;
  const emphasisScale = 1.35;
  const carriedRadius = 20;
  const toolbarHeight = 72;
  const previewWidth = 224;
  const previewHeight = 272;
  const fadedOpacity = 0.12;
  const fadedTopicOpacity = 0.4;
  const hoverFadedOpacity = 0.35;
  const initialSettleMs = 200;
  const reducedMotionSettleMs = 1500;

  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let height = $state(0);
  let hovered = $state.raw<{ node: PositionedNode; point: Point }>();

  let carried = $state.raw<Carried>();

  const relatedIds = $derived(hovered ? getRelatedNodeIds(graph, hovered.node.id) : undefined);
  const emphasizedId = $derived(carried?.node.id ?? hovered?.node.id ?? peekedId);

  let transform: ZoomTransform = zoomIdentity;
  let getView: (() => ZoomTransform | undefined) | undefined = () => getFittingTransform();
  let zoomTarget: ZoomTransform | undefined;
  let pressed: Pressed | undefined;
  let frame: number | undefined;

  const requestDraw = () => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      const { isSettling } = layout;
      if (isSettling) {
        layout.tick();
      }
      const isMoving = followView();
      draw();
      if (isSettling || isMoving) {
        requestDraw();
      }
    });
  };

  const layout = new GraphLayout();
  const thumbnails = new ThumbnailCache(requestDraw);

  const toLocalPoint = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const { left, top } = canvas!.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };

  const findNode = (point: Point) => {
    const [x, y] = transform.invert([point.x, point.y]);
    return layout.find(x, y, 4 / transform.k);
  };

  const zoomBehavior = zoom<HTMLCanvasElement, unknown>()
    .scaleExtent([minScale, maxScale])
    .clickDistance(clickTolerance)
    .filter((event: MouseEvent | TouchEvent) => {
      if (event.type === 'wheel') {
        return true;
      }
      if (!(event instanceof MouseEvent)) {
        const { touches } = event;
        // eslint-disable-next-line tscompat/tscompat
        return touches.length > 1 || !findNode(toLocalPoint(touches[0]));
      }
      return !event.button && !findNode(toLocalPoint(event));
    })
    .on('zoom', (event: { transform: ZoomTransform; sourceEvent: Event | null }) => {
      transform = event.transform;
      if (event.sourceEvent) {
        setView();
        hovered = undefined;
      }
      requestDraw();
    });

  const setView = (next?: typeof getView) => {
    getView = next;
    zoomTarget = undefined;
  };

  const getFittingTransform = (ids?: ReadonlySet<string>) => {
    const targets = ids ? layout.nodes.filter(({ id }) => ids.has(id)) : layout.nodes;
    if (targets.length === 0 || width === 0 || height === 0) {
      return;
    }

    const padding = 48;
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { x, y, radius } of targets) {
      left = Math.min(left, x - radius);
      right = Math.max(right, x + radius);
      top = Math.min(top, y - radius);
      bottom = Math.max(bottom, y + radius);
    }
    const scale = Math.min(
      Math.max(1, width - padding * 2) / (right - left),
      Math.max(1, height - toolbarHeight - padding * 2) / (bottom - top),
      ids ? 3.5 : 1.5,
    );
    const k = Math.max(minScale, scale);
    return zoomIdentity
      .translate(width / 2 - ((left + right) / 2) * k, (height + toolbarHeight) / 2 - ((top + bottom) / 2) * k)
      .scale(k);
  };

  const followView = () => {
    const target = getView?.();
    if (!target || !canvas) {
      return false;
    }

    const isClose =
      Math.abs(target.x - transform.x) < 0.5 &&
      Math.abs(target.y - transform.y) < 0.5 &&
      Math.abs(target.k / transform.k - 1) < 0.002;
    const step = isClose || prefersReducedMotion.current ? 1 : 0.16;
    const next = zoomIdentity
      .translate(transform.x + (target.x - transform.x) * step, transform.y + (target.y - transform.y) * step)
      .scale(transform.k + (target.k - transform.k) * step);
    select(canvas).call(zoomBehavior.transform, next);
    return step < 1;
  };

  const getPalette = () => {
    const styles = getComputedStyle(canvas!);
    const read = (name: string) => styles.getPropertyValue(`--immich-ui-${name}`).trim();
    return {
      surface: read('light'),
      topic: read('light-100'),
      outline: read('light-400'),
      link: read('light-300'),
      text: read('dark'),
      accent: read('primary-500'),
      font: styles.fontFamily,
      theme: themeManager.value === Theme.Dark ? ('dark' as const) : ('light' as const),
    };
  };

  type Palette = ReturnType<typeof getPalette>;

  const setFont = (context: CanvasRenderingContext2D, font: string) => {
    // eslint-disable-next-line tscompat/tscompat
    context.font = font;
  };

  const drawLinks = (context: CanvasRenderingContext2D, palette: Palette, getOpacity: (id: string) => number) => {
    const batches = groupBy(layout.links, ({ source, target }) =>
      [source.type, Math.min(getOpacity(source.id), getOpacity(target.id))].join(':'),
    );

    context.strokeStyle = palette.link;
    for (const batch of Object.values(batches)) {
      const [{ source, target }] = batch;
      const path = new Path2D();
      for (const link of batch) {
        path.moveTo(link.source.x, link.source.y);
        path.lineTo(link.target.x, link.target.y);
      }
      context.globalAlpha = Math.min(getOpacity(source.id), getOpacity(target.id));
      context.lineWidth = (source.type === 'topic' ? 3 : 1) / Math.max(transform.k, 0.4);
      context.stroke(path);
    }
  };

  const drawScreenshot = (
    context: CanvasRenderingContext2D,
    node: PositionedNode & ScreenshotGraphItemNode,
    palette: Palette,
  ) => {
    const { x, y } = node;
    const isCarried = node.id === carried?.node.id;
    const emphasizedRadius = Math.max(node.radius * emphasisScale, (isCarried ? carriedRadius : 0) / transform.k);
    const radius = node.id === emphasizedId ? emphasizedRadius : node.radius;
    const isSelected = node.id === selectedId;
    const color = screenshotStateColors[node.state][palette.theme];
    const thumbnail = radius * transform.k >= thumbnailMinRadius ? thumbnails.get(node.id, node.thumbhash) : undefined;
    const outline = new Path2D();

    if (thumbnail) {
      const { naturalWidth, naturalHeight } = thumbnail;
      const size = Math.min(naturalWidth, naturalHeight);
      const left = (naturalWidth - size) / 2;
      outline.roundRect(x - radius, y - radius, radius * 2, radius * 2, radius * 0.3);
      context.save();
      context.clip(outline);
      context.drawImage(thumbnail, left, 0, size, size, x - radius, y - radius, radius * 2, radius * 2);
      context.restore();
    } else {
      outline.arc(x, y, radius * 0.7, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill(outline);
    }

    if (thumbnail || isSelected) {
      context.lineWidth = Math.min(radius / 3, (isSelected ? 4 : 2) / transform.k);
      context.strokeStyle = isSelected ? palette.accent : color;
      context.stroke(outline);
    }
  };

  const drawTopic = (context: CanvasRenderingContext2D, node: PositionedNode & TopicGraphNode, palette: Palette) => {
    const isDropTarget = node.id === carried?.target?.id;
    const isSelected = node.id === selectedId || isDropTarget;
    const radius = node.radius * (isDropTarget ? 1.15 : 1);
    const outline = new Path2D();
    outline.arc(node.x, node.y, radius, 0, Math.PI * 2);
    context.fillStyle = palette.topic;
    context.fill(outline);
    context.lineWidth = (isSelected ? 4 : node.id === emphasizedId ? 3 : 1.5) / transform.k;
    context.strokeStyle = isSelected ? palette.accent : palette.outline;
    context.stroke(outline);
    context.fillStyle = palette.text;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    setFont(context, `${radius}px ${palette.font}`);
    context.fillText(node.icon, node.x, node.y + node.radius * 0.06);
  };

  const drawTopicLabels = (context: CanvasRenderingContext2D, palette: Palette, getOpacity: (id: string) => number) => {
    const placed: Box[] = [];
    const topicNodes = layout.nodes
      .filter((node) => node.type === 'topic')
      .sort(
        (a, b) =>
          Number(b.id === emphasizedId) - Number(a.id === emphasizedId) ||
          Number(b.id === selectedId) - Number(a.id === selectedId) ||
          Number(!!a.parentId) - Number(!!b.parentId) ||
          b.count - a.count,
      );

    context.textAlign = 'center';
    context.textBaseline = 'top';
    for (const node of topicNodes) {
      const [x, y] = transform.apply([node.x, node.y + node.radius]);
      const fontSize = node.parentId ? 12 : 14;
      const text = `${node.name} · ${node.count}`;
      setFont(context, `${node.parentId ? 500 : 600} ${fontSize}px ${palette.font}`);
      const halfWidth = context.measureText(text).width / 2;
      const box = { left: x - halfWidth - 4, right: x + halfWidth + 4, top: y + 3, bottom: y + fontSize + 8 };
      const isOverlapping = placed.some(
        (other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top,
      );
      if (isOverlapping) {
        continue;
      }

      placed.push(box);
      const opacity = getOpacity(node.id);
      const background = new Path2D();
      background.roundRect(box.left - 2, box.top, box.right - box.left + 4, box.bottom - box.top, 7);
      context.globalAlpha = opacity * 0.85;
      context.fillStyle = palette.surface;
      context.fill(background);
      context.globalAlpha = opacity;
      context.fillStyle = palette.text;
      context.fillText(text, x, y + 5);
    }
  };

  const draw = () => {
    const context = canvas?.getContext('2d');
    if (!canvas || !context || width === 0 || height === 0) {
      return;
    }

    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }

    const palette = getPalette();
    const activeIds = highlightedIds ?? relatedIds;
    const inactiveOpacity = highlightedIds ? fadedOpacity : hoverFadedOpacity;
    const getOpacity = (id: string) => {
      const isActive = !activeIds || activeIds.has(id) || id === emphasizedId;
      const isTopic = layout.get(id)?.type === 'topic';
      if (isActive || (isTopic && carried)) {
        return 1;
      }
      return isTopic ? fadedTopicOpacity : inactiveOpacity;
    };
    const [left, top] = transform.invert([0, 0]);
    const [right, bottom] = transform.invert([width, height]);

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.translate(transform.x, transform.y);
    context.scale(transform.k, transform.k);
    drawLinks(context, palette, getOpacity);

    const emphasized = layout.get(emphasizedId);
    const isRaised = emphasized?.type === 'screenshot';
    const orderedNodes = isRaised ? [...layout.nodes, emphasized] : layout.nodes;
    for (const [index, node] of orderedNodes.entries()) {
      if (isRaised && node === emphasized && index < layout.nodes.length) {
        continue;
      }
      const { x, y, radius } = node;
      if (x + radius < left || x - radius > right || y + radius < top || y - radius > bottom) {
        continue;
      }
      context.globalAlpha = getOpacity(node.id);
      if (node.type === 'topic') {
        drawTopic(context, node, palette);
      } else {
        drawScreenshot(context, node, palette);
      }
    }

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawTopicLabels(context, palette, getOpacity);
    context.globalAlpha = 1;
    thumbnails.trim();
  };

  const updateGraph = (next: ScreenshotGraph) => {
    const isFirst = layout.nodes.length === 0;
    layout.update(next);
    if (prefersReducedMotion.current) {
      layout.settle(reducedMotionSettleMs);
      layout.stop();
    } else if (isFirst) {
      layout.settle(initialSettleMs);
    }
    hovered = undefined;
    carried = undefined;
    pressed = undefined;
  };

  export const focus = (ids?: ReadonlySet<string>) => {
    setView(() => getFittingTransform(ids));
    requestDraw();
  };

  export const reveal = (id: string) => {
    const node = layout.get(id);
    if (!node) {
      return;
    }

    const margin = 64;
    const [x, y] = transform.apply([node.x, node.y]);
    const isVisible =
      x > margin && x < width - margin && y > toolbarHeight + margin && y < height - margin && !layout.isSettling;
    if (isVisible && transform.k >= legibleScale * 0.6) {
      setView();
    } else {
      const k = Math.max(transform.k, legibleScale);
      setView(() => {
        const { x, y } = layout.get(id) ?? node;
        return zoomIdentity.translate(width / 2 - x * k, (height + toolbarHeight) / 2 - y * k).scale(k);
      });
    }
    requestDraw();
  };

  export const zoomBy = (factor: number) => {
    const from = zoomTarget ?? transform;
    const k = Math.min(maxScale, Math.max(minScale, from.k * factor));
    const [x, y] = from.invert([width / 2, height / 2]);
    const next = zoomIdentity.translate(width / 2 - x * k, height / 2 - y * k).scale(k);
    setView(() => next);
    zoomTarget = next;
    requestDraw();
  };

  const onpointerdown = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) {
      releasePointer();
      return;
    }
    const start = toLocalPoint(event);
    pressed = { node: findNode(start), start, moved: false };
    if (pressed.node) {
      canvas?.setPointerCapture(event.pointerId);
    }
  };

  const onpointermove = (event: PointerEvent) => {
    const point = toLocalPoint(event);
    if (!pressed) {
      const node = event.pointerType === 'touch' ? undefined : findNode(point);
      hovered = node && { node, point };
      return;
    }

    if (Math.hypot(point.x - pressed.start.x, point.y - pressed.start.y) > clickTolerance) {
      pressed.moved = true;
    }
    if (pressed.node && pressed.moved) {
      const [x, y] = transform.invert([point.x, point.y]);
      hovered = undefined;
      setView();
      if (pressed.node.type === 'screenshot') {
        const topic = layout.findTopic(x, y, 10 / transform.k);
        const dropLabel = topic && getDropLabel(pressed.node.id, topic.id);
        layout.carry(pressed.node, x, y);
        carried = { node: pressed.node, point, target: dropLabel ? { id: topic.id, label: dropLabel } : undefined };
      } else {
        layout.drag(pressed.node, x, y);
      }
      requestDraw();
    }
  };

  const releasePointer = () => {
    if (pressed?.node) {
      layout.release(pressed.node);
    }
    if (carried) {
      layout.reheat();
      if (prefersReducedMotion.current) {
        layout.settle(reducedMotionSettleMs);
      }
    }
    carried = undefined;
    pressed = undefined;
    requestDraw();
  };

  const onpointerup = () => {
    const released = pressed;
    const dropped = carried;
    releasePointer();
    if (dropped?.target) {
      onDrop(dropped.node.id, dropped.target.id);
    } else if (released && !released.moved) {
      onSelect(released.node?.id);
    }
  };

  const ondblclick = (event: MouseEvent) => {
    const node = findNode(toLocalPoint(event));
    if (node?.type === 'screenshot') {
      onOpen(node.id);
    }
  };

  onMount(() => {
    select(canvas!).call(zoomBehavior).on('dblclick.zoom', null);
    return () => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame);
      }
    };
  });

  $effect(() => {
    const next = graph;
    untrack(() => {
      updateGraph(next);
      requestDraw();
    });
  });

  $effect(() => {
    void [width, height, selectedId, highlightedIds, hovered, carried, emphasizedId, themeManager.value];
    requestDraw();
  });
</script>

<div
  class="relative size-full overflow-hidden"
  role="group"
  aria-label={label}
  bind:clientWidth={width}
  bind:clientHeight={height}
>
  <canvas
    bind:this={canvas}
    class={[
      'absolute inset-0 size-full touch-none',
      carried ? 'cursor-grabbing' : hovered ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing',
    ]}
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    onpointercancel={releasePointer}
    onpointerleave={() => (hovered = undefined)}
    {ondblclick}
  ></canvas>

  {#if hovered}
    {const { node, point } = $derived(hovered)}
    <div
      class="pointer-events-none absolute z-10 w-56 overflow-hidden rounded-xl border border-light-200 bg-light shadow-lg"
      style:left="{Math.max(8, point.x + 18 + previewWidth > width ? point.x - 18 - previewWidth : point.x + 18)}px"
      style:top="{Math.max(8, Math.min(point.y + 18, height - (node.type === 'topic' ? 72 : previewHeight)))}px"
      data-testid="screenshot-graph-preview"
      in:fade={{ duration: 100, delay: 120 }}
    >
      {@render preview(node)}
    </div>
  {/if}

  {#if carried?.target}
    <div
      class="pointer-events-none absolute z-10 -translate-x-1/2 rounded-full bg-primary px-3 py-1.5 text-xs font-medium whitespace-nowrap text-light shadow-lg"
      style:left="{carried.point.x}px"
      style:top="{Math.max(8, carried.point.y - 56)}px"
      role="status"
    >
      {carried.target.label}
    </div>
  {/if}
</div>
