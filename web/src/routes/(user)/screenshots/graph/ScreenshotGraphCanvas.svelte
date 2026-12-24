<script lang="ts">
  import {
    getRelatedNodeIds,
    screenshotRadius,
    screenshotStateColors,
    type ClusterGraphNode,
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
  const maxScale = 10;
  const clickTolerance = 5;
  const thumbnailMinRadius = 8;
  const legibleScale = 3.5;
  const clusterFocusScale = 5;
  const titleScale = 6;
  const clusterLabelMinRadius = 44;
  const labelMargin = 64;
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

  const getVisualRadius = ({ type, radius }: PositionedNode) => {
    const { k } = transform;
    if (type === 'topic') {
      return (radius * (k < 1 ? k ** 0.8 : Math.min(1.2, k ** 0.5))) / k;
    }
    return type === 'screenshot' && k > 1 ? radius * k ** -0.15 : radius;
  };

  const isShowingThumbnails = () => transform.k * screenshotRadius >= thumbnailMinRadius;

  const toLocalPoint = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const { left, top } = canvas!.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };

  const isHit = (node: PositionedNode, distance: number) =>
    distance <= getVisualRadius(node) + (node.type === 'cluster' ? 0 : 4 / transform.k);

  const isPannable = (point: Point) => {
    const node = findNode(point);
    return !node || node.type === 'cluster';
  };

  const findNode = (point: Point) => {
    const [x, y] = transform.invert([point.x, point.y]);
    const node = layout.find(x, y, isHit);
    const parent = node && layout.getParent(node);
    return node?.type === 'screenshot' && parent?.type === 'cluster' && !isShowingThumbnails() ? parent : node;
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
        return touches.length > 1 || isPannable(toLocalPoint(touches[0]));
      }
      return !event.button && isPannable(toLocalPoint(event));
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

  const getFittingTransform = (isTarget?: (node: PositionedNode) => boolean) => {
    const targets = isTarget ? layout.nodes.filter((node) => isTarget(node)) : layout.nodes;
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
      isTarget ? clusterFocusScale : 1.5,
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
    const visibleLinks = layout.links.filter(({ source, target, isSecondary }) =>
      isSecondary ? source.id === emphasizedId || source.id === selectedId : target.type !== 'cluster',
    );
    const batches = groupBy(visibleLinks, ({ source, target }) =>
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
      context.lineWidth =
        (source.type === 'topic' ? 3 : source.type === 'cluster' ? 2 : 1) / Math.max(transform.k, 0.4);
      context.stroke(path);
    }
  };

  const drawCluster = (
    context: CanvasRenderingContext2D,
    node: PositionedNode & ClusterGraphNode,
    palette: Palette,
  ) => {
    const outline = new Path2D();
    outline.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
    context.fillStyle = palette.topic;
    context.fill(outline);
    if (node.id === selectedId || node.id === emphasizedId) {
      context.lineWidth = 2 / transform.k;
      context.strokeStyle = node.id === selectedId ? palette.accent : palette.outline;
      context.stroke(outline);
    }
  };

  const drawScreenshot = (
    context: CanvasRenderingContext2D,
    node: PositionedNode & ScreenshotGraphItemNode,
    palette: Palette,
  ) => {
    const { x, y } = node;
    const isCarried = node.id === carried?.node.id;
    const baseRadius = getVisualRadius(node);
    const emphasizedRadius = Math.max(baseRadius * emphasisScale, (isCarried ? carriedRadius : 0) / transform.k);
    const radius = node.id === emphasizedId ? emphasizedRadius : baseRadius;
    const isSelected = node.id === selectedId;
    const color = screenshotStateColors[node.state][palette.theme];
    const thumbnail = radius * transform.k >= thumbnailMinRadius ? thumbnails.get(node.id, node.thumbhash) : undefined;
    const outline = new Path2D();

    if (thumbnail) {
      const { naturalWidth, naturalHeight } = thumbnail;
      const uncropped = Math.min(1, Math.max(0, (radius * transform.k - 16) / 16));
      const shortSide = Math.min(naturalWidth, naturalHeight);
      const sourceWidth = shortSide + (naturalWidth - shortSide) * uncropped;
      const sourceHeight = shortSide + (naturalHeight - shortSide) * uncropped;
      const scale = (radius * 2) / Math.max(sourceWidth, sourceHeight);
      const halfWidth = (sourceWidth * scale) / 2;
      const halfHeight = (sourceHeight * scale) / 2;
      outline.roundRect(
        x - halfWidth,
        y - halfHeight,
        halfWidth * 2,
        halfHeight * 2,
        Math.min(halfWidth * 0.3, 8 / transform.k),
      );
      context.save();
      context.clip(outline);
      context.drawImage(
        thumbnail,
        (naturalWidth - sourceWidth) / 2,
        0,
        sourceWidth,
        sourceHeight,
        x - halfWidth,
        y - halfHeight,
        halfWidth * 2,
        halfHeight * 2,
      );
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
    const radius = getVisualRadius(node) * (isDropTarget ? 1.15 : 1);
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
    context.fillText(node.icon, node.x, node.y + radius * 0.06);
  };

  type Label = {
    id: string;
    text: string;
    x: number;
    y: number;
    fontSize: number;
    fontWeight: number;
    opacity: number;
    maxWidth?: number;
  };

  const truncate = (context: CanvasRenderingContext2D, text: string, maxWidth: number) => {
    if (context.measureText(text).width <= maxWidth) {
      return text;
    }
    let end = Math.floor((text.length * maxWidth) / context.measureText(text).width);
    while (end > 1 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
      end--;
    }
    return `${text.slice(0, end).trimEnd()}…`;
  };

  const getTopicLabels = (): Label[] =>
    layout.nodes
      .filter((node) => node.type === 'topic')
      .sort(
        (a, b) =>
          Number(b.id === emphasizedId) - Number(a.id === emphasizedId) ||
          Number(b.id === selectedId) - Number(a.id === selectedId) ||
          Number(!!a.parentId) - Number(!!b.parentId) ||
          b.count - a.count,
      )
      .map((node) => {
        const [x, y] = transform.apply([node.x, node.y + getVisualRadius(node)]);
        const [fontSize, fontWeight] = node.parentId ? [12, 500] : [14, 600];
        return { id: node.id, text: `${node.name} · ${node.count}`, x, y: y + 3, fontSize, fontWeight, opacity: 1 };
      });

  const getClusterLabels = (): Label[] => {
    const labels: Label[] = [];
    const clusters = layout.nodes.filter((node) => node.type === 'cluster').sort((a, b) => b.count - a.count);
    for (const node of clusters) {
      const radius = node.radius * transform.k;
      const [x, y] = transform.apply([node.x, node.y]);
      const labelX = Math.min(width - labelMargin, Math.max(labelMargin, x));
      const hullOffset = Math.abs(labelX - x);
      if (radius < clusterLabelMinRadius || hullOffset > radius) {
        continue;
      }
      const hullHeight = Math.sqrt(radius ** 2 - hullOffset ** 2);
      const labelY = Math.max(y - hullHeight - 8, toolbarHeight + 28);
      if (labelY > Math.min(height, y + hullHeight - 24)) {
        continue;
      }
      labels.push({
        id: node.id,
        text: `${node.name} · ${node.count}`,
        x: labelX,
        y: labelY,
        fontSize: 13,
        fontWeight: 600,
        opacity: Math.min(1, (radius - clusterLabelMinRadius) / 12 + 0.2),
      });
    }
    return labels;
  };

  const getScreenshotTitles = (): Label[] => {
    if (transform.k < titleScale) {
      return [];
    }
    const labels: Label[] = [];
    for (const node of layout.nodes) {
      const [x, y] = transform.apply([node.x, node.y + getVisualRadius(node)]);
      if (node.type !== 'screenshot' || x < 0 || x > width || y < 0 || y > height) {
        continue;
      }
      labels.push({
        id: node.id,
        text: node.label,
        x,
        y: y + 2,
        fontSize: 12,
        fontWeight: 400,
        opacity: Math.min(1, transform.k - titleScale + 0.2),
        maxWidth: transform.k * 20,
      });
    }
    return labels;
  };

  const drawLabels = (context: CanvasRenderingContext2D, palette: Palette, getOpacity: (id: string) => number) => {
    const placed: Box[] = [];
    context.textAlign = 'center';
    context.textBaseline = 'top';
    for (const label of [...getTopicLabels(), ...getClusterLabels(), ...getScreenshotTitles()]) {
      const { id, x, y, fontSize, fontWeight, maxWidth } = label;
      setFont(context, `${fontWeight} ${fontSize}px ${palette.font}`);
      const text = maxWidth ? truncate(context, label.text, maxWidth) : label.text;
      const halfWidth = context.measureText(text).width / 2;
      const box = { left: x - halfWidth - 4, right: x + halfWidth + 4, top: y, bottom: y + fontSize + 5 };
      const isOverlapping = placed.some(
        (other) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top,
      );
      if (isOverlapping) {
        continue;
      }

      placed.push(box);
      const opacity = getOpacity(id) * label.opacity;
      const background = new Path2D();
      background.roundRect(box.left - 2, box.top, box.right - box.left + 4, box.bottom - box.top, 7);
      context.globalAlpha = opacity * 0.85;
      context.fillStyle = palette.surface;
      context.fill(background);
      context.globalAlpha = opacity;
      context.fillStyle = palette.text;
      context.fillText(text, x, y + 2);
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
      const type = layout.get(id)?.type;
      const isTopic = type === 'topic' || type === 'cluster';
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
      } else if (node.type === 'cluster') {
        drawCluster(context, node, palette);
      } else {
        drawScreenshot(context, node, palette);
      }
    }

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawLabels(context, palette, getOpacity);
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
    setView(() => getFittingTransform(ids && (({ id }) => ids.has(id))));
    requestDraw();
  };

  export const focusGroup = (groupId: string) => {
    setView(() => getFittingTransform((node) => layout.isWithin(node, groupId)));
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
    if (pressed.node && pressed.node.type !== 'cluster') {
      canvas?.setPointerCapture(event.pointerId);
    }
  };

  const onpointermove = (event: PointerEvent) => {
    const point = toLocalPoint(event);
    if (!pressed) {
      const node = event.pointerType === 'touch' ? undefined : findNode(point);
      const isBackground = !node || (node.type === 'cluster' && isShowingThumbnails());
      hovered = isBackground ? undefined : { node, point };
      return;
    }

    if (Math.hypot(point.x - pressed.start.x, point.y - pressed.start.y) > clickTolerance) {
      pressed.moved = true;
    }
    if (pressed.node && pressed.node.type !== 'cluster' && pressed.moved) {
      const [x, y] = transform.invert([point.x, point.y]);
      hovered = undefined;
      setView();
      if (pressed.node.type === 'screenshot') {
        const topic = layout.findTopic(x, y, (node, distance) => distance <= getVisualRadius(node) + 10 / transform.k);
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
    if (pressed?.node && pressed.node.type !== 'cluster') {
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
      style:top="{Math.max(8, Math.min(point.y + 18, height - (node.type === 'screenshot' ? previewHeight : 72)))}px"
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
