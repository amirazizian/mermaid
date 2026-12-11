/**
 * Places each caption written outside its shape (the name of an event, a gateway, a data object or
 * a data store) once every route is final, and makes room for it where no place round its shape
 * is free.
 *
 * A shape keeps a band under it for its name, and the routes are drawn to keep clear of it. The
 * passes after the router still bring a line through a name: one that leaves the shape from its
 * bottom, or a message that passes beside it. Here, against the final shapes, routes and texts, a
 * caption that is clean where it is stays there; another takes the cheapest free place round its
 * shape, in the order a reader looks for a name: under, above, beside and at the corners, slid
 * along each side. A caption with no free place is given room next to its shape, at the nearest
 * line no shape lies across, and looks again; the room is taken out again when that does not help.
 *
 * The place is handed to the drawing as `metadata.captionAt`, the caption's middle measured from
 * the node's. It acts only on nodes whose shape writes its caption outside it
 * (`metadata.caption`), so a layout of other nodes is left as it is. It runs before the labels
 * are anchored for the last time and the notes are placed, which keep clear of it.
 */
import type { Edge, LayoutData, Node } from '../../types.js';
import { laneOf } from './artifactPlacement.js';
import { readAnchor } from './anchoredNodes.js';
import { endpointRectOf } from './direction/endpointClip.js';
import {
  inflateRect,
  rectFromCenterSize,
  rectOfNodeBounds,
  rectsOverlap,
} from './direction/geometry.js';
import type { Point, RectBounds } from './direction/geometry.js';
import { isLaneIn } from './lanes.js';
import { openRoom } from './makeRoom.js';
import { strokeEntersRect } from './notePlacement.js';

/** The room between a shape and its caption. */
const GAP = 6;
/** How far a caption keeps from a line, and from a shape or another text, where it moves to. */
const LINE_ROOM = 3;
const ROOM = 3;
/** How far a caption that stays keeps from a line: closer than this, a line touches it. */
const TOUCH = 1;
/** What a place on a side of the shape where its notes are drawn costs, in px of distance. */
const NOTE_SIDE_COST = 200;
/** How far a slid caption moves per step. */
const SLIDE_STEP = 4;
/** Room kept round a caption in the room made for it. */
const ROOM_MARGIN = GAP + 2 * ROOM + 4;
/** A route this much longer than the straight way between its ends, and by this much, is a detour. */
const DETOUR_RATIO = 1.6;
const DETOUR_SLACK = 80;
/** How far inside its lane a caption stays. */
const LANE_ROOM = 2;

export type CaptionPlace =
  | 'below'
  | 'above'
  | 'right'
  | 'left'
  | 'below-right'
  | 'below-left'
  | 'above-right'
  | 'above-left';

/** How much less a reader expects each place, in px of distance it is worth. */
const PLACE_BIAS: Record<CaptionPlace, number> = {
  below: 0,
  above: 6,
  right: 10,
  left: 14,
  'below-right': 20,
  'below-left': 22,
  'above-right': 26,
  'above-left': 28,
};

/** What a node says of its caption: its size, and how far under the node's middle it is drawn. */
interface CaptionSize {
  width: number;
  height: number;
  y: number;
}

/** Where the layout placed a caption: its middle, measured from the node's, and the place's name. */
export interface CaptionAt {
  x: number;
  y: number;
  place: CaptionPlace;
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The caption a node writes outside its shape, if it writes one. */
export function captionSizeOf(node: Node | undefined): CaptionSize | undefined {
  const caption = node?.metadata?.caption as Partial<CaptionSize> | undefined;
  return caption &&
    isNumber(caption.width) &&
    isNumber(caption.height) &&
    isNumber(caption.y) &&
    caption.width > 0 &&
    caption.height > 0 &&
    isNumber(node?.x) &&
    isNumber(node?.y)
    ? (caption as CaptionSize)
    : undefined;
}

/**
 * The box a node's caption is drawn in: where the layout placed it, or under the shape where the
 * shape writes it. Undefined for a node that writes no caption outside its shape.
 */
export function captionBoxOf(node: Node | undefined): RectBounds | undefined {
  const caption = captionSizeOf(node);
  if (!caption) {
    return undefined;
  }
  const at = node!.metadata?.captionAt as CaptionAt | undefined;
  const dx = at ? at.x : 0;
  const dy = at ? at.y : caption.y;
  return rectFromCenterSize(node!.x! + dx, node!.y! + dy, caption.width, caption.height);
}

interface Candidate {
  place: CaptionPlace;
  /** The caption's middle. */
  x: number;
  y: number;
  cost: number;
}

/**
 * Every place a caption of `width` by `height` may go round `shape`, cheapest first: each of the
 * eight places, and each side slid along the shape while the caption still faces it.
 */
export function captionCandidates(shape: RectBounds, width: number, height: number): Candidate[] {
  const cx = (shape.left + shape.right) / 2;
  const cy = (shape.top + shape.bottom) / 2;
  const below = shape.bottom + GAP + height / 2;
  const above = shape.top - GAP - height / 2;
  const right = shape.right + GAP + width / 2;
  const left = shape.left - GAP - width / 2;
  const middles: Record<CaptionPlace, [number, number]> = {
    below: [cx, below],
    above: [cx, above],
    right: [right, cy],
    left: [left, cy],
    'below-right': [right, below],
    'below-left': [left, below],
    'above-right': [right, above],
    'above-left': [left, above],
  };
  const candidates: Candidate[] = [];
  const add = (place: CaptionPlace, x: number, y: number, slide: number) =>
    candidates.push({
      place,
      x,
      y,
      cost: Math.hypot(x - cx, y - cy) + PLACE_BIAS[place] + slide * 0.5,
    });
  for (const place of Object.keys(middles) as CaptionPlace[]) {
    const [x, y] = middles[place];
    add(place, x, y, 0);
    if (place === 'below' || place === 'above') {
      const reach = width / 2 + (shape.right - shape.left) / 4;
      for (let d = SLIDE_STEP; d <= reach; d += SLIDE_STEP) {
        add(place, x + d, y, d);
        add(place, x - d, y, d);
      }
    } else if (place === 'right' || place === 'left') {
      const reach = height / 2 + (shape.bottom - shape.top) / 4;
      for (let d = SLIDE_STEP; d <= reach; d += SLIDE_STEP) {
        add(place, x, y + d, d);
        add(place, x, y - d, d);
      }
    }
  }
  return candidates.sort((a, b) => a.cost - b.cost);
}

/** What a caption is held against: lines, shapes, other texts and the lane it stays in. */
interface Scene {
  segments: [Point, Point][];
  solid: RectBounds[];
  inside?: RectBounds;
}

/** Whether a caption at `box` touches no line, shape or text and stays in its lane. */
export function isFreeFor(
  box: RectBounds,
  scene: Scene,
  lineRoom = LINE_ROOM,
  room = ROOM
): boolean {
  if (
    scene.inside &&
    (box.left < scene.inside.left ||
      box.right > scene.inside.right ||
      box.top < scene.inside.top ||
      box.bottom > scene.inside.bottom)
  ) {
    return false;
  }
  const grown = inflateRect(box, lineRoom);
  if (scene.segments.some(([a, b]) => strokeEntersRect(a, b, grown))) {
    return false;
  }
  const spaced = inflateRect(box, room);
  return !scene.solid.some((r) => rectsOverlap(spaced, r));
}

/** Whether an edge is the line of a note, which the note pass draws afresh after this one. */
const isNoteLine = (edge: Edge, byId: Map<string, Node>) =>
  [edge.start, edge.end].some((id) => {
    const face = id ? byId.get(id)?.metadata?.attachFace : undefined;
    return face === 'left' || face === 'right';
  });

/**
 * Places the captions written outside their shapes last; see the top of this file. Returns the
 * ids of the nodes whose caption it could not give a free place.
 */
export function placeCaptionsLast(
  layout: LayoutData,
  nodeByIdMap: Map<string, any>,
  { room = true }: { room?: boolean } = {}
): Set<string> {
  const nodes = layout.nodes ?? [];
  const byId = nodeByIdMap as Map<string, Node>;
  const captioned = nodes.filter((node) => !node.isGroup && captionSizeOf(node));
  const unplaced = new Set<string>();
  if (!captioned.length) {
    return unplaced;
  }
  const isLane = isLaneIn(nodes);

  const sceneOf = (node: Node): Scene => {
    const segments: [Point, Point][] = [];
    for (const edge of layout.edges ?? []) {
      // A note's line is drawn afresh later, but where the note finds no better place it keeps
      // the line it has: it is kept clear of as any other.
      if (edge.isLayoutOnly || !edge.points) {
        continue;
      }
      const points = edge.points as Point[];
      for (let i = 1; i < points.length; i++) {
        segments.push([points[i - 1], points[i]]);
      }
    }
    const solid: RectBounds[] = [];
    for (const other of nodes) {
      if (other.isGroup) {
        const title = other.groupTitleRect as RectBounds | undefined;
        if (title) {
          solid.push(title);
        }
        continue;
      }
      if (other === node) {
        solid.push(endpointRectOf(node)!);
        continue;
      }
      const shape = other.isEdgeLabel ? rectOfNodeBounds(other) : endpointRectOf(other);
      if (shape) {
        solid.push(shape);
      }
      const caption = captionBoxOf(other);
      if (caption) {
        solid.push(caption);
      }
    }
    const lane = laneOf(node, byId, isLane);
    const laneBox = lane && rectOfNodeBounds(lane);
    return { segments, solid, inside: laneBox && inflateRect(laneBox, -LANE_ROOM) };
  };

  /** The cheapest free place for a node's caption now, with room to spare first. */
  /**
   * The sides of a shape its notes are drawn on, which the note pass places them on again after
   * this one: the side each note lies on now, and with more than one note both sides of that axis.
   */
  const noteSidesOf = (node: Node, shape: RectBounds): Set<string> => {
    const sides = new Set<string>();
    const notes = nodes.filter((n) => readAnchor(n)?.hostId === node.id && n.metadata?.attachFace);
    for (const note of notes) {
      const dx = note.x! - (shape.left + shape.right) / 2;
      const dy = note.y! - (shape.top + shape.bottom) / 2;
      const level = Math.abs(dy) >= Math.abs(dx);
      sides.add(level ? (dy > 0 ? 'below' : 'above') : dx > 0 ? 'right' : 'left');
      if (notes.length > 1) {
        sides.add(level ? (dy > 0 ? 'above' : 'below') : dx > 0 ? 'left' : 'right');
      }
    }
    return sides;
  };

  const search = (node: Node): CaptionAt | undefined => {
    const caption = captionSizeOf(node)!;
    const shape = endpointRectOf(node)!;
    const scene = sceneOf(node);
    const taken = noteSidesOf(node, shape);
    const candidates = captionCandidates(shape, caption.width, caption.height)
      .map((c) => ({
        ...c,
        cost: c.cost + (c.place.split('-').some((side) => taken.has(side)) ? NOTE_SIDE_COST : 0),
      }))
      .sort((a, b) => a.cost - b.cost);
    for (const [lineRoom, room] of [
      [LINE_ROOM, ROOM],
      [TOUCH + 1, 1],
    ]) {
      const found = candidates.find((c) =>
        isFreeFor(
          rectFromCenterSize(c.x, c.y, caption.width, caption.height),
          scene,
          lineRoom,
          room
        )
      );
      if (found) {
        return { x: found.x - node.x!, y: found.y - node.y!, place: found.place };
      }
    }
    return undefined;
  };

  for (const node of captioned) {
    const caption = captionSizeOf(node)!;
    const metadata = (node.metadata ??= {});
    delete metadata.captionAt;
    const here = captionBoxOf(node)!;
    if (isFreeFor(here, sceneOf(node), TOUCH, 0)) {
      metadata.captionAt = { x: 0, y: caption.y, place: 'below' } satisfies CaptionAt;
      continue;
    }
    const place = search(node) ?? (room ? makeRoomFor(node) : undefined);
    if (place) {
      metadata.captionAt = place;
    } else {
      unplaced.add(node.id);
    }
  }
  return unplaced;

  /**
   * Opens room beside a node's shape, on the side where a strip can go in nearest, then on the
   * others, and keeps the first that gives its caption a free place.
   */
  function makeRoomFor(node: Node): CaptionAt | undefined {
    const caption = captionSizeOf(node)!;
    const lane = laneOf(node, byId, isLane);
    const sides = (
      [
        ['y', 1],
        ['x', 1],
        ['x', -1],
        ['y', -1],
      ] as const
    )
      .map(([axis, towards]) => ({ axis, towards, ...cutFor(node, lane, axis, towards) }))
      .filter((side) => side.cut !== undefined)
      .sort((a, b) => a.distance - b.distance);
    for (const { axis, towards } of sides) {
      // Found again: room made on one side may have moved the others.
      const { cut } = cutFor(node, lane, axis, towards);
      const full = (axis === 'y' ? caption.height : caption.width) + ROOM_MARGIN;
      if (cut === undefined || wouldMakeADetour(layout, byId, axis, cut, full)) {
        continue;
      }
      // Half the room first: part of what the caption needs is often free already.
      for (const by of [Math.ceil(full / 2), full]) {
        openRoom(layout, axis, cut, by);
        const place = search(node);
        if (place) {
          return place;
        }
        openRoom(layout, axis, cut + by - 0.5, -by);
      }
    }
    return undefined;
  }

  /**
   * The line nearest a node's shape, going `towards` along `axis`, that no shape lies across: a
   * strip put in there takes no shape apart. A caption or a label may lie across it, as it moves
   * with the node it belongs to or is set on its line again afterwards. Undefined past the lane.
   */
  function cutFor(node: Node, lane: Node | undefined, axis: 'x' | 'y', towards: -1 | 1) {
    const [low, high] = axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
    const shape = endpointRectOf(node)!;
    const laneBox = lane && rectOfNodeBounds(lane);
    const limit = laneBox ? (towards > 0 ? laneBox[high] - 1 : laneBox[low] + 1) : undefined;
    const spans: [number, number][] = [];
    for (const other of nodes) {
      const box = !other.isGroup && !other.isEdgeLabel ? endpointRectOf(other) : undefined;
      if (box) {
        spans.push([box[low], box[high]]);
      }
    }
    const from = towards > 0 ? shape[high] + 1 : shape[low] - 1;
    let cut = from;
    for (let moved = true; moved; ) {
      moved = false;
      for (const [start, end] of spans) {
        if (cut > start - 0.5 && cut < end + 0.5) {
          cut = towards > 0 ? end + 1 : start - 1;
          moved = true;
        }
      }
      if (limit !== undefined && (towards > 0 ? cut > limit : cut < limit)) {
        return { cut: undefined, distance: Infinity };
      }
    }
    return { cut, distance: Math.abs(cut - from) };
  }
}

/**
 * Whether room `by` wide at `cut` along `axis` would make a route a detour: one that crosses the
 * line there and back grows by twice the room, which a long route takes and a short one does not.
 * The lines of notes are left out, as the note pass draws them afresh.
 */
export function wouldMakeADetour(
  layout: LayoutData,
  byId: Map<string, Node>,
  axis: 'x' | 'y',
  cut: number,
  by: number
): boolean {
  return (layout.edges ?? []).some((edge) => {
    const points = (edge.points ?? []) as Point[];
    if (edge.isLayoutOnly || isNoteLine(edge, byId) || points.length < 2) {
      return false;
    }
    const crossings = points.filter(
      (p, i, all) => i > 0 && (all[i - 1][axis] - cut) * (p[axis] - cut) < 0
    ).length;
    if (crossings < 2) {
      return false;
    }
    const length = points.reduce(
      (sum, p, i) => (i ? sum + Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : sum),
      0
    );
    const [first, last] = [points[0], points[points.length - 1]];
    const straight = Math.hypot(last.x - first.x, last.y - first.y);
    const grown = length + 2 * Math.floor(crossings / 2) * by;
    return grown > DETOUR_RATIO * straight && grown - straight > DETOUR_SLACK;
  });
}
