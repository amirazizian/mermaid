import type { LayoutData, Node } from '../../types.js';
import { readAnchor } from './anchoredNodes.js';
import type { AnchorPin, AnchorSide } from './anchoredNodes.js';
import { isLaneIn } from './lanes.js';
import { endpointRectOf, obstaclesOf } from './direction/endpointClip.js';
import { inflateRect, rectOfNodeBounds, rectsOverlap } from './direction/geometry.js';
import type { Point, RectBounds } from './direction/geometry.js';
import { segmentEntersRect } from './direction/vertexPorts.js';

/** Room kept between a moved node and the shapes and texts round it. */
const ROOM = 12;
/** Overlaps smaller than this are left alone. */
const TOUCH = 2;
/** How far apart the places tried beside the host are. */
const STEP = 24;
/** How far from its host a place is looked for before the lane is made larger instead. */
const REACH = 480;
/** What making the lane larger costs, in pixels of distance from the host. */
const GROWTH_COST = 80;
/** What each flow a place lies on costs: the flow can still be led round it. */
const FLOW_COST = 60;

const boxAt = (node: Node, x: number, y: number): RectBounds => ({
  left: x - node.width! / 2,
  right: x + node.width! / 2,
  top: y - node.height! / 2,
  bottom: y + node.height! / 2,
});

const isMeasured = (node: Node | undefined): node is Node =>
  node !== undefined &&
  [node.x, node.y, node.width, node.height].every(
    (value) => typeof value === 'number' && Number.isFinite(value)
  );

const gapBetween = (a: RectBounds, b: RectBounds) =>
  Math.hypot(
    Math.max(a.left - b.right, b.left - a.right, 0),
    Math.max(a.top - b.bottom, b.top - a.bottom, 0)
  );

const holds = (outer: RectBounds, inner: RectBounds) =>
  inner.left >= outer.left &&
  inner.right <= outer.right &&
  inner.top >= outer.top &&
  inner.bottom <= outer.bottom;

/** The lane a node sits in. */
function laneOf(
  node: Node,
  byId: Map<string, Node>,
  isLane: (group: Node) => boolean
): Node | undefined {
  const seen = new Set<string>();
  let parent = node.parentId ? byId.get(node.parentId) : undefined;
  while (parent && !seen.has(parent.id)) {
    if (isLane(parent)) {
      return parent;
    }
    seen.add(parent.id);
    parent = parent.parentId ? byId.get(parent.parentId) : undefined;
  }
  return undefined;
}

/**
 * Opens `by` pixels of room at `cut` along an axis: all that lies past it moves on, and a lane or
 * a pool that spans it grows. Routes keep their right angles, as every point is moved alike.
 */
function openRoom(layout: LayoutData, axis: 'x' | 'y', cut: number, by: number): void {
  const moved = (value: number) => (value > cut ? value + by : value);
  const size = axis === 'x' ? 'width' : 'height';
  const [low, high] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
  for (const node of layout.nodes ?? []) {
    if (!isMeasured(node)) {
      continue;
    }
    const start = moved(node[axis]! - node[size]! / 2);
    const end = moved(node[axis]! + node[size]! / 2);
    if (node.isGroup) {
      node[axis] = (start + end) / 2;
      node[size] = end - start;
      const title = node.groupTitleRect;
      if (title) {
        title[low] = moved(title[low]);
        title[high] = moved(title[high]);
      }
    } else {
      node[axis] = moved(node[axis]!);
    }
  }
  for (const edge of layout.edges ?? []) {
    for (const point of edge.points ?? []) {
      point[axis] = moved(point[axis]);
    }
  }
}

/** The side of the host that faces a box. */
function sideTowards(host: RectBounds, box: RectBounds): AnchorSide {
  const gaps: [AnchorSide, number][] = [
    ['bottom', box.top - host.bottom],
    ['top', host.top - box.bottom],
    ['right', box.left - host.right],
    ['left', host.left - box.right],
  ];
  return gaps.reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

/**
 * Finds a free place for each stood-off node (a note, a data object) that still lies on a shape or
 * a text: the nearest one to its host inside their lane, or, when there is none near, one in room
 * made for it at the lane's far border. A node that overlaps nothing stays where it is.
 */
export function settleArtifacts(
  layout: LayoutData,
  pins: AnchorPin[],
  direction: 'TB' | 'LR' | 'BT' | 'RL'
): AnchorPin[] {
  const nodes = layout.nodes ?? [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const isLane = isLaneIn(nodes);
  // Across the flow, where a lane can grow.
  const across = direction === 'LR' || direction === 'RL' ? 'y' : 'x';
  const far = across === 'y' ? 'bottom' : 'right';

  return pins.map((pin) => {
    const node = byId.get(pin.nodeId);
    const host = byId.get(pin.hostId);
    if (!isMeasured(node) || !isMeasured(host) || !readAnchor(node)?.gap) {
      return pin;
    }
    const gap = readAnchor(node)!.gap!;
    const obstacles = obstaclesOf(byId)
      .filter((o) => o.id !== node.id && !byId.get(o.id)?.isEdgeLabel)
      .flatMap((o) => [o.shape, o.text])
      .filter((rect): rect is RectBounds => rect !== undefined);
    const here = boxAt(node, node.x!, node.y!);
    const band = laneOf(host, byId, isLane);
    const bandBox = band && rectOfNodeBounds(band);
    const title = band?.groupTitleRect as RectBounds | undefined;
    const meets = (box: RectBounds, room: number) =>
      obstacles.some((rect) => rectsOverlap(inflateRect(rect, room), box));
    if (!meets(here, -TOUCH) && !(title && rectsOverlap(inflateRect(title, -TOUCH), here))) {
      return pin;
    }

    const hostRect = endpointRectOf(host) ?? boxAt(host, host.x!, host.y!);
    const routes = (layout.edges ?? [])
      .filter((edge) => edge.start !== node.id && edge.end !== node.id && edge.points)
      .map((edge) => edge.points as Point[]);
    const cost = (box: RectBounds) =>
      gapBetween(box, hostRect) +
      FLOW_COST *
        routes.filter((points) =>
          points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, box))
        ).length +
      // Of two places as near, the one on the side the node was given.
      (sideTowards(hostRect, box) === pin.side ? 0 : ROOM);
    const inside = bandBox && inflateRect(bandBox, -ROOM);
    const free = (box: RectBounds) =>
      !meets(box, ROOM) &&
      gapBetween(box, hostRect) >= gap - 1 &&
      (!inside || holds(inside, box)) &&
      !(title && rectsOverlap(title, box));

    let best: { x: number; y: number; cost: number } | undefined;
    const reachX = Math.ceil((REACH + node.width! / 2) / STEP);
    const reachY = Math.ceil((REACH + node.height! / 2) / STEP);
    // Places in line with the host's borders first, then a grid round it.
    const xs = [
      hostRect.left - gap - node.width! / 2,
      hostRect.right + gap + node.width! / 2,
      ...Array.from({ length: 2 * reachX + 1 }, (_, i) => host.x! + (i - reachX) * STEP),
    ];
    const ys = [
      hostRect.top - gap - node.height! / 2,
      hostRect.bottom + gap + node.height! / 2,
      ...Array.from({ length: 2 * reachY + 1 }, (_, i) => host.y! + (i - reachY) * STEP),
    ];
    for (const x of xs) {
      for (const y of ys) {
        const box = boxAt(node, x, y);
        const distance = gapBetween(box, hostRect);
        if (distance > REACH || (best && distance >= best.cost) || !free(box)) {
          continue;
        }
        const total = cost(box);
        if (!best || total < best.cost) {
          best = { x, y, cost: total };
        }
      }
    }

    if (bandBox) {
      // Just inside the lane's far border, next to the host along the flow.
      const extent = across === 'y' ? node.height! : node.width!;
      const border = bandBox[far];
      const centre = border + extent / 2;
      const along = across === 'y' ? host.x! : host.y!;
      const half = (across === 'y' ? node.width! : node.height!) / 2;
      const [lo, hi] =
        across === 'y'
          ? [Math.max(bandBox.left, title?.right ?? bandBox.left), bandBox.right]
          : [Math.max(bandBox.top, title?.bottom ?? bandBox.top), bandBox.bottom];
      const placeAlong = Math.min(Math.max(along, lo + ROOM + half), hi - ROOM - half);
      const grown =
        across === 'y' ? boxAt(node, placeAlong, centre) : boxAt(node, centre, placeAlong);
      if (
        (!best || gapBetween(grown, hostRect) + GROWTH_COST < best.cost) &&
        hi - lo >= 2 * (half + ROOM)
      ) {
        openRoom(layout, across, border - 1, extent + ROOM);
        best = {
          x: (grown.left + grown.right) / 2,
          y: (grown.top + grown.bottom) / 2,
          cost: 0,
        };
      }
    }
    if (!best) {
      return pin;
    }
    node.x = best.x;
    node.y = best.y;
    const side = sideTowards(hostRect, boxAt(node, best.x, best.y));
    if (node.metadata?.attachFace === 'left' || node.metadata?.attachFace === 'right') {
      // The face its line leaves by turns to the host, or it would run back through the text.
      const isLeft = side === 'left' || (side !== 'right' && best.x < host.x!);
      node.metadata.attachFace = isLeft ? 'right' : 'left';
    }
    const outward = {
      top: { x: 0, y: -1 },
      bottom: { x: 0, y: 1 },
      left: { x: -1, y: 0 },
      right: { x: 1, y: 0 },
    }[side];
    return { nodeId: pin.nodeId, hostId: pin.hostId, side, x: best.x, y: best.y, outward };
  });
}
