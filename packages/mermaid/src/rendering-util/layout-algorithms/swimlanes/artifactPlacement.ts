import type { LayoutData, Node } from '../../types.js';
import { readAnchor } from './anchoredNodes.js';
import type { AnchorPin, AnchorSide } from './anchoredNodes.js';
import { isLaneIn } from './lanes.js';
import { freeCut, openRoom } from './makeRoom.js';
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
/**
 * What a place costs from which the node's line cannot run straight, or in one turn, to its host:
 * a note is met at its bracket only, and from elsewhere its line has to go round it.
 */
const HOOK_COST = 150;
/** How far from the host's corner a line from a bracket over it is to meet its border. */
const OFF_CORNER = 18;
/** How far inside its bracket a note's line leaves it, as the line itself is drawn. */
const FACE_INSET = 3;
/** A flow this far inside a place's edge only grazes it: the routes are not final yet. */
const GRAZE = 4;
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
export function laneOf(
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
 * Finds a free place for each stood-off node (a note, a data object) that lies on a shape, a text
 * or a flow: the nearest one to its host inside their lane from which its line reaches the host
 * simply, or one in room made for it, at the nearest line beside the host that no shape lies
 * across. A node that lies on nothing stays where it is.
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
  const [near, far] = across === 'y' ? (['top', 'bottom'] as const) : (['left', 'right'] as const);

  return pins.map((pin) => {
    const node = byId.get(pin.nodeId);
    const host = byId.get(pin.hostId);
    if (!isMeasured(node) || !isMeasured(host) || !readAnchor(node)?.gap) {
      return pin;
    }
    const gap = readAnchor(node)!.gap!;
    const around = obstaclesOf(byId).filter(
      (o) => o.id !== node.id && !byId.get(o.id)?.isEdgeLabel
    );
    const isRect = (rect: RectBounds | undefined): rect is RectBounds => rect !== undefined;
    const obstacles = around.flatMap((o) => [o.shape, o.text]).filter(isRect);
    // What the node's line may not run through: its host's caption too, but not the host.
    const inTheWay = around
      .flatMap((o) => (o.id === host.id ? [o.text] : [o.shape, o.text]))
      .filter(isRect);
    const here = boxAt(node, node.x!, node.y!);
    const band = laneOf(host, byId, isLane);
    const bandBox = band && rectOfNodeBounds(band);
    const title = band?.groupTitleRect as RectBounds | undefined;
    const meets = (box: RectBounds, room: number) =>
      obstacles.some((rect) => rectsOverlap(inflateRect(rect, room), box));
    const routes = (layout.edges ?? [])
      .filter((edge) => edge.start !== node.id && edge.end !== node.id && edge.points)
      .map((edge) => edge.points as Point[]);
    const hasBracket =
      node.metadata?.attachFace === 'left' || node.metadata?.attachFace === 'right';
    const flowsOn = (box: RectBounds) =>
      routes.filter((points) =>
        points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, box, GRAZE))
      ).length;
    const onNothing =
      !meets(here, -TOUCH) && !(title && rectsOverlap(inflateRect(title, -TOUCH), here));
    // A note in its lane is also taken off a flow it lies on, where a better place is found.
    if (onNothing && !(hasBracket && bandBox && holds(bandBox, here) && flowsOn(here))) {
      return pin;
    }

    const hostRect = endpointRectOf(host) ?? boxAt(host, host.x!, host.y!);
    const hostHalf = (hostRect.right - hostRect.left) / 2;
    /** What the line from a place to the host costs: nothing when it is straight or turns once. */
    const hook = (box: RectBounds): number => {
      if (!hasBracket) {
        return 0;
      }
      const side = sideTowards(hostRect, box);
      const upright = side === 'top' || side === 'bottom';
      // The bracket is turned to the host, as below.
      const bracket = (box.left + box.right) / 2 < host.x! ? box.right : box.left;
      if (
        hasBracket &&
        upright &&
        Math.abs(bracket - host.x!) > Math.max(hostHalf - OFF_CORNER, FACE_INSET + 1)
      ) {
        return HOOK_COST;
      }
      // Beside the host, it is to stand level with it, clear of the host's corners.
      const level = (box.top + box.bottom) / 2;
      const reach = Math.max((hostRect.bottom - hostRect.top) / 2 - OFF_CORNER, 1);
      if (!upright && Math.abs(level - (hostRect.top + hostRect.bottom) / 2) > reach) {
        return HOOK_COST;
      }
      const inset = bracket === box.left ? FACE_INSET : -FACE_INSET;
      const x = upright
        ? hasBracket
          ? Math.min(Math.max(bracket + inset, hostRect.left), hostRect.right)
          : Math.min(Math.max(host.x!, box.left), box.right)
        : 0;
      const y = level;
      const [from, to]: [Point, Point] = upright
        ? [
            { x, y: side === 'top' ? box.bottom : box.top },
            { x, y: side === 'top' ? hostRect.top : hostRect.bottom },
          ]
        : [
            { x: side === 'left' ? box.right : box.left, y },
            { x: side === 'left' ? hostRect.left : hostRect.right, y },
          ];
      return inTheWay.some((rect) => segmentEntersRect(from, to, rect)) ? HOOK_COST : 0;
    };
    const cost = (box: RectBounds) =>
      gapBetween(box, hostRect) +
      FLOW_COST * flowsOn(box) +
      hook(box) +
      // Of two places as near, the one on the side the node was given.
      (sideTowards(hostRect, box) === pin.side ? 0 : ROOM);
    const inside = bandBox && inflateRect(bandBox, -ROOM);
    const free = (box: RectBounds) =>
      !meets(box, ROOM) &&
      gapBetween(box, hostRect) >= gap - 1 &&
      (!inside || holds(inside, box)) &&
      !(title && rectsOverlap(title, box));

    let best: { x: number; y: number; cost: number; stays?: boolean } | undefined = onNothing
      ? { x: node.x!, y: node.y!, cost: cost(here), stays: true }
      : undefined;
    const reachX = Math.ceil((REACH + node.width! / 2) / STEP);
    const reachY = Math.ceil((REACH + node.height! / 2) / STEP);
    // Places in line with the host's borders first, then a grid round it.
    const xs = [
      hostRect.left - gap - node.width! / 2,
      hostRect.right + gap + node.width! / 2,
      // With its bracket over the host, for a straight line.
      host.x! + node.width! / 2 - FACE_INSET,
      host.x! - node.width! / 2 + FACE_INSET,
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
      // Room made for it: a strip at the nearest line above or below the host (beside it, where
      // the flow runs downward) that no shape lies across, or else at the lane's border.
      const extent = across === 'y' ? node.height! : node.width!;
      const half = (across === 'y' ? node.width! : node.height!) / 2;
      const [lo, hi] =
        across === 'y'
          ? [Math.max(bandBox.left, title?.right ?? bandBox.left), bandBox.right]
          : [Math.max(bandBox.top, title?.bottom ?? bandBox.top), bandBox.bottom];
      const hostBox = rectOfNodeBounds(host) ?? hostRect;
      const others = nodes.filter((other) => other !== node);
      const strips = ([-1, 1] as const).flatMap((towards) => {
        const border = towards > 0 ? bandBox[far] - 1 : bandBox[near] + 1;
        // No nearer to the host than the room it keeps round itself.
        const from =
          towards > 0
            ? Math.max(hostBox[far] + 1, hostRect[far] + gap - ROOM / 2)
            : Math.min(hostBox[near] - 1, hostRect[near] - gap + ROOM / 2);
        const cut = freeCut(others, across, from, towards, border) ?? border;
        // Where the strip will be, the host moved on if it lies past the cut.
        const moves = (value: number) => (value > cut ? value + extent + ROOM : value);
        const centre = cut + (extent + ROOM) / 2;
        const wanted =
          across === 'y' ? (hasBracket ? host.x! + half - FACE_INSET : host.x!) : host.y!;
        const placeAlong = Math.min(Math.max(wanted, lo + ROOM + half), hi - ROOM - half);
        const box =
          across === 'y' ? boxAt(node, placeAlong, centre) : boxAt(node, centre, placeAlong);
        const moved = (rect: RectBounds): RectBounds =>
          across === 'y'
            ? { ...rect, top: moves(rect.top), bottom: moves(rect.bottom) }
            : { ...rect, left: moves(rect.left), right: moves(rect.right) };
        const distance = gapBetween(box, moved(hostRect));
        return hi - lo >= 2 * (half + ROOM) && distance <= REACH
          ? [
              {
                cut,
                box,
                cost:
                  GROWTH_COST +
                  distance +
                  (placeAlong === wanted || !hasBracket ? 0 : HOOK_COST) +
                  // Of two as near, the one on the side the node was given.
                  ((towards > 0 ? far : near) === pin.side ? 0 : ROOM),
              },
            ]
          : [];
      });
      const strip = strips.sort((p, q) => p.cost - q.cost)[0];
      if (strip && (!best || strip.cost < best.cost)) {
        openRoom(layout, across, strip.cut, extent + ROOM);
        best = {
          x: (strip.box.left + strip.box.right) / 2,
          y: (strip.box.top + strip.box.bottom) / 2,
          cost: 0,
        };
      }
    }
    if (!best || best.stays) {
      return pin;
    }
    node.x = best.x;
    node.y = best.y;
    // The host may have moved with the room that was made.
    const hostNow = endpointRectOf(host) ?? boxAt(host, host.x!, host.y!);
    const side = sideTowards(hostNow, boxAt(node, best.x, best.y));
    if (hasBracket && node.metadata) {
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
