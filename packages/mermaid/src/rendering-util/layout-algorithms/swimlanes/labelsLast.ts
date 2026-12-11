/**
 * Gives the label of a flow or a message that still lies on a line, a shape or another text a
 * clean place on its own line, once every route is final, and makes room for it where its line has
 * none.
 *
 * Labels are anchored to their lines by `anchorLabelsToPolyline`, whose last fallbacks accept a
 * place on another line, and the labels of messages get room between the participants
 * (`placeLabelsBetweenParticipants`), where several messages can run side by side. A label that is
 * clean where they set it stays. Another takes the clean place on its line nearest to where it is.
 * Where the line has none, room is opened at a line it lies across: a strip that moves that line,
 * or the shape it lies on, away from the label. The room is taken out again when it does not help.
 * A label that still has no place is written right beside its line, on the side that is clear:
 * lines that leave one gateway run too close for a label on either, and no strip parts them.
 *
 * It runs after the captions are placed and before the notes, and keeps clear of the captions.
 */
import type { Edge, LayoutData, Node } from '../../types.js';
import { captionBoxOf, wouldMakeADetour } from './captionsLast.js';
import { endpointRectOf } from './direction/endpointClip.js';
import {
  inflateRect,
  rectContainsRect,
  rectFromCenterSize,
  rectOfNodeBounds,
  rectsOverlap,
} from './direction/geometry.js';
import type { Point, RectBounds } from './direction/geometry.js';
import { buildLaneModel } from './lanes.js';
import { openRoom } from './makeRoom.js';
import { strokeEntersRect } from './notePlacement.js';

/** How far a label keeps from another line, a shape or a text. */
const ROOM = 2;
/** How far along its line a label keeps from its ends, past half its own length. */
const END_ROOM = 12;
/** How far a label keeps from a bend of its own line. */
const BEND_ROOM = 3;
/** How finely places along a line are tried. */
const STEP = 4;
/** How far off its line a label is written that has no place on it. */
const BESIDE_GAP = 3;
/** How far such a label keeps from another line: further than from its own, whose it is read as. */
const BESIDE_ROOM = 6;
/** Room kept round a label in the room made for it. */
const ROOM_MARGIN = 16;
/** How many strips are tried for one label, at the most. */
const MOST_CUTS = 4;

interface Labelled {
  edge: Edge & { points: Point[] };
  label: Node;
}

const crossesBorder = (lane: RectBounds, rect: RectBounds) =>
  rectsOverlap(lane, rect) && !rectContainsRect(lane, rect);

/**
 * The places along a line where a label's middle may go, with how far along the line each is and
 * whether the line runs level there.
 */
function placesAlong(
  points: Point[],
  w: number,
  h: number
): (Point & { along: number; level: boolean })[] {
  const places: (Point & { along: number; level: boolean })[] = [];
  const lengths = points.map((p, i) =>
    i ? Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0
  );
  const total = lengths.reduce((a, b) => a + b, 0);
  let along = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = lengths[i];
    if (length < 0.5) {
      continue;
    }
    const level = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
    const half = level ? w / 2 : h / 2;
    for (let d = 0; d <= length; d += STEP) {
      const at = along + d;
      if (at < half + END_ROOM || total - at < half + END_ROOM) {
        continue;
      }
      const t = d / length;
      places.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, along: at, level });
    }
    along += length;
  }
  return places;
}

/** The points where a line turns. */
function bendsOf(points: Point[]): Point[] {
  return points.filter((p, i) => {
    if (i === 0 || i === points.length - 1) {
      return false;
    }
    const [a, b] = [points[i - 1], points[i + 1]];
    return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-3;
  });
}

/**
 * Places the labels of flows and messages last; see the top of this file. Returns the ids of the
 * labels it could not give a clean place.
 */
export function placeLabelsLast(
  layout: LayoutData,
  nodeByIdMap: Map<string, any>,
  { room = true }: { room?: boolean } = {}
): Set<string> {
  const nodes = layout.nodes ?? [];
  const byId = nodeByIdMap as Map<string, Node>;
  const labelled: Labelled[] = [];
  for (const edge of layout.edges ?? []) {
    const label = edge.labelNodeId ? byId.get(edge.labelNodeId) : undefined;
    if (
      !edge.isLayoutOnly &&
      label &&
      edge.points &&
      edge.points.length > 1 &&
      label.width! > 0 &&
      label.height! > 0 &&
      [label.x, label.y].every(Number.isFinite)
    ) {
      labelled.push({ edge: edge as Labelled['edge'], label });
    }
  }
  const unplaced = new Set<string>();
  if (!labelled.length) {
    return unplaced;
  }
  const laneModel = buildLaneModel(nodes);
  const lanesNow = () =>
    nodes.filter((n) => laneModel.isLane(n.id)).flatMap((n) => rectOfNodeBounds(n) ?? []);

  /**
   * Whether a label at `rect` lies on no other line, shape or text, and over no lane border,
   * and keeps `room` from each.
   */
  const isClean = (
    { edge, label }: Labelled,
    rect: RectBounds,
    lanes: RectBounds[],
    room = ROOM
  ) => {
    const roomy = inflateRect(rect, room);
    for (const other of layout.edges ?? []) {
      if (other === edge || other.isLayoutOnly || !other.points) {
        continue;
      }
      const points = other.points as Point[];
      for (let i = 1; i < points.length; i++) {
        if (strokeEntersRect(points[i - 1], points[i], roomy)) {
          return false;
        }
      }
    }
    for (const node of nodes) {
      if (node === label) {
        continue;
      }
      if (node.isGroup) {
        const title = node.groupTitleRect as RectBounds | undefined;
        if (title && rectsOverlap(roomy, title)) {
          return false;
        }
        continue;
      }
      const shape = node.isEdgeLabel ? rectOfNodeBounds(node) : endpointRectOf(node);
      const caption = captionBoxOf(node);
      if ((shape && rectsOverlap(roomy, shape)) || (caption && rectsOverlap(roomy, caption))) {
        return false;
      }
    }
    return !lanes.some((lane) => crossesBorder(lane, roomy));
  };

  const rectOf = (label: Node, x = label.x!, y = label.y!) =>
    rectFromCenterSize(x, y, label.width!, label.height!);

  /** The clean place on the label's own line nearest to where it is now. */
  const search = (item: Labelled): Point | undefined => {
    const { edge, label } = item;
    const lanes = lanesNow();
    const bends = bendsOf(edge.points);
    let best: (Point & { cost: number }) | undefined;
    for (const p of placesAlong(edge.points, label.width!, label.height!)) {
      const cost = Math.hypot(p.x - label.x!, p.y - label.y!);
      if (best && cost >= best.cost) {
        continue;
      }
      const rect = rectOf(label, p.x, p.y);
      const nearBend = inflateRect(rect, BEND_ROOM);
      if (
        bends.some(
          (b) =>
            b.x > nearBend.left &&
            b.x < nearBend.right &&
            b.y > nearBend.top &&
            b.y < nearBend.bottom
        )
      ) {
        continue;
      }
      if (isClean(item, rect, lanes)) {
        best = { x: p.x, y: p.y, cost };
      }
    }
    return best;
  };

  /**
   * The clean place right beside the label's own line nearest to where it is now: off the line
   * by a small gap, on either side, where the line itself does not turn into it.
   */
  const searchBeside = (item: Labelled): Point | undefined => {
    const { edge, label } = item;
    const lanes = lanesNow();
    const [w, h] = [label.width!, label.height!];
    let best: (Point & { cost: number }) | undefined;
    for (const p of placesAlong(edge.points, w, h)) {
      for (const side of [-1, 1]) {
        const at = p.level
          ? { x: p.x, y: p.y + side * (h / 2 + BESIDE_GAP) }
          : { x: p.x + side * (w / 2 + BESIDE_GAP), y: p.y };
        const cost = Math.hypot(at.x - label.x!, at.y - label.y!);
        if (best && cost >= best.cost) {
          continue;
        }
        const rect = rectOf(label, at.x, at.y);
        const ownLineIn = edge.points.some(
          (q, i) => i > 0 && strokeEntersRect(edge.points[i - 1], q, rect)
        );
        if (!ownLineIn && isClean(item, rect, lanes, BESIDE_ROOM)) {
          best = { ...at, cost };
        }
      }
    }
    return best;
  };

  const setAt = (label: Node, at: Point) => {
    label.x = at.x;
    label.y = at.y;
    const rect = rectOf(label);
    const lane = nodes
      .filter((n) => laneModel.isLane(n.id))
      .map((n) => ({ n, box: rectOfNodeBounds(n) }))
      .filter(({ box }) => box && rectContainsRect(box, rect))
      .sort(
        (a, b) =>
          (a.box!.right - a.box!.left) * (a.box!.bottom - a.box!.top) -
          (b.box!.right - b.box!.left) * (b.box!.bottom - b.box!.top)
      )[0];
    if (lane) {
      label.parentId = lane.n.id;
    }
  };

  /**
   * The lines a strip may be put in at to move what a label lies on away from it: just past each
   * level or upright stretch of another line through it, and each shape or text under it, on the
   * label's side. A strip takes no shape apart.
   */
  const cutsFor = ({ edge, label }: Labelled): { axis: 'x' | 'y'; cut: number }[] => {
    const rect = inflateRect(rectOf(label), ROOM);
    const cuts: { axis: 'x' | 'y'; cut: number }[] = [];
    const add = (axis: 'x' | 'y', at: number) => {
      const centre = label[axis]!;
      // Just before the thing on the label's side, so that it moves away and the label does not.
      cuts.push({ axis, cut: centre < at ? at - 0.5 : at + 0.5 });
    };
    for (const other of layout.edges ?? []) {
      if (other === edge || other.isLayoutOnly || !other.points) {
        continue;
      }
      const points = other.points as Point[];
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        if (!strokeEntersRect(a, b, rect)) {
          continue;
        }
        if (Math.abs(a.x - b.x) < 0.5) {
          add('x', a.x);
        } else if (Math.abs(a.y - b.y) < 0.5) {
          add('y', a.y);
        }
      }
    }
    for (const node of nodes) {
      const shape =
        node !== label && !node.isGroup && !node.isEdgeLabel ? endpointRectOf(node) : undefined;
      if (shape && rectsOverlap(rect, shape)) {
        for (const axis of ['x', 'y'] as const) {
          const [low, high] =
            axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
          add(axis, label[axis]! < (shape[low] + shape[high]) / 2 ? shape[low] : shape[high]);
        }
      }
    }
    const spans = (axis: 'x' | 'y') => {
      const [low, high] =
        axis === 'x' ? (['left', 'right'] as const) : (['top', 'bottom'] as const);
      return nodes.flatMap((n) => {
        const box = !n.isGroup && !n.isEdgeLabel ? endpointRectOf(n) : undefined;
        return box ? [[box[low], box[high]] as const] : [];
      });
    };
    const seen = new Set<string>();
    return cuts.filter(({ axis, cut }) => {
      const key = `${axis}${Math.round(cut)}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return !spans(axis).some(([start, end]) => cut > start - 0.5 && cut < end + 0.5);
    });
  };

  for (const item of labelled) {
    if (isClean(item, rectOf(item.label), lanesNow())) {
      continue;
    }
    const at = search(item) ?? (room ? makeRoomFor(item) : undefined) ?? searchBeside(item);
    if (at) {
      setAt(item.label, at);
    } else {
      unplaced.add(item.label.id);
    }
  }
  return unplaced;

  /**
   * Opens room at the lines the label lies across, one at a time: a strip that gives the label a
   * clean place ends the search, one that takes something off it is kept while the next is
   * tried, and all are taken out again when the label finds no clean place in the end.
   */
  function makeRoomFor(item: Labelled): Point | undefined {
    const kept: { axis: 'x' | 'y'; cut: number; by: number }[] = [];
    let inTheWay = cutsFor(item).length;
    for (let round = 0; round < MOST_CUTS && inTheWay > 0; round++) {
      let progress = false;
      for (const { axis, cut } of cutsFor(item)) {
        const by = (axis === 'x' ? item.label.width! : item.label.height!) + ROOM_MARGIN;
        if (wouldMakeADetour(layout, byId, axis, cut, by)) {
          continue;
        }
        // Half the room first: part of what the label needs is often free already.
        const half = Math.ceil(by / 2);
        openRoom(layout, axis, cut, half);
        const early = search(item);
        if (early) {
          return early;
        }
        openRoom(layout, axis, cut + half - 0.5, -half);
        openRoom(layout, axis, cut, by);
        const at = search(item);
        if (at) {
          return at;
        }
        const left = cutsFor(item).length;
        if (left < inTheWay) {
          kept.push({ axis, cut, by });
          inTheWay = left;
          progress = true;
          break;
        }
        openRoom(layout, axis, cut + by - 0.5, -by);
      }
      if (!progress) {
        break;
      }
    }
    for (const { axis, cut, by } of kept.reverse()) {
      openRoom(layout, axis, cut + by - 0.5, -by);
    }
    return undefined;
  }
}
