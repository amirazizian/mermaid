/**
 * Places each note (a text annotation, stood off its element) once every route is final, and
 * draws its line as one straight stroke from its bracket to its element's drawn outline.
 *
 * A note is placed before the flows are final and its line is then rewritten by passes meant for
 * flows, which know nothing of the bracket: the line can loop round the note or its element, run
 * along a flow, or end where a flow ends. Here, last, each note's line is drawn afresh. A note
 * whose present place gives a clean stroke stays there; another takes the place round its element
 * from which the stroke costs least: its length, each flow it crosses, and standing with its
 * bracket turned to another element. No stroke runs along a flow or through a shape or a text.
 * Where no place keeps the full room round the note, one nearer the shapes and texts round it is
 * taken, then one further from its element; only a note that has no place to draw a stroke from
 * at all keeps the place and the line it had.
 *
 * A note that finds no clean place is given room beside its element, at the nearest line no shape
 * lies across, and looks again; the room is taken out again when that does not help. A note that
 * is clean where it stands, only nearer the things round it than the full room, is given none, and the
 * least room that gives a place is tried first, as a note half beside its neighbours needs a part
 * of its own height only. All room is
 * made before any stroke is drawn, as `openRoom` keeps right angles but would stretch a stroke.
 */
import type { LayoutData, Node } from '../../types.js';
import { laneOf } from './artifactPlacement.js';
import { readAnchor } from './anchoredNodes.js';
import { endpointRectOf, meetsAtVertices, obstaclesOf } from './direction/endpointClip.js';
import type { RoutedEdge } from './direction/endpointClip.js';
import { inflateRect, rectOfNodeBounds, rectsOverlap } from './direction/geometry.js';
import type { Point, RectBounds } from './direction/geometry.js';
import { isLaneIn } from './lanes.js';
import { freeCut, openRoom } from './makeRoom.js';

/** Room kept between a note and the shapes and texts round it. */
const ROOM = 10;
/**
 * The least room a note keeps from the shapes and texts round it, where no place keeps the full
 * room: none, as the note's box already holds a margin round its text. It stands clear of them,
 * which is what a reader needs, only nearer than is tidy.
 */
const TIGHT_ROOM = 0;
/** Room kept between a note and the flows round it. */
const FLOW_ROOM = 8;
/** How near its element a note may stand, at the least. */
const NEAREST = 14;
/** How far from its element a place is looked for, and how far apart the places tried are. */
const REACH = 300;
const STEP = 12;
/** How far a note is looked for when no place within `REACH` gives it a clean stroke. */
const FAR_REACH = 600;
/** What each flow a stroke crosses costs, in pixels of length. */
const CROSSING_COST = 80;
/** What a stroke from another point than the one nearest the element costs. */
const OTHER_POINT_COST = 6;
/** What a place costs where the bracket is turned to another element more than to its own. */
const FACING_COST = 200;
/** How much cheaper another place has to be for a note to move there. */
const MOVE_GAIN = 24;
/** How far a stroke ends from the bracket's ends, and from a flat-sided element's corners. */
const BRACKET_END = 8;
const OFF_CORNER = 18;
/** A stroke this near a flow, for this long, runs along it. */
const BESIDE = 8.5;
const BESIDE_RUN = 30;
const ON_TRACK = 3.5;
const ON_TRACK_RUN = 8;
/** How far apart the points of a stroke are, where it is held against the flows near it. */
const SAMPLE = 2;
/** Room a stroke keeps from a shape, and from a text. */
const SHAPE_ROOM = 3;
const TEXT_ROOM = 2;
/** How far past its bracket a note is taken to point, and how much of an element it is to hold. */
const FACING_REACH = 40;
const FACING_HOLD = 24;
const FACING_MARGIN = 8;
/** A shape this large is a frame round others, not an element a note could be taken for. */
const FRAME_SIZE = 600;
/** Room kept round a note in the room made for it. */
const ROOM_MARGIN = 2 * ROOM + 8;
/** The parts of a note's extent tried as room for it, the least first. */
const ROOM_PARTS = [0.25, 0.5, 0.75, 1];

const DIAMOND_SHAPES = /gateway|diamond|question|decision/;

type Face = 'left' | 'right';
type Outline = 'diamond' | 'circle' | 'box';

interface Segment {
  a: Point;
  b: Point;
}

interface NoteLine {
  edge: RoutedEdge & { points: Point[] };
  note: Node;
  host: Node;
  noteIsStart: boolean;
}

/** How much room a note keeps round it, and how far from its element it may stand. */
interface Keep {
  room: number;
  reach: number;
}

/** The full room, then the least, then the least further away: each tried when the last fails. */
const FULL: Keep = { room: ROOM, reach: REACH };
const TIGHT: Keep = { room: TIGHT_ROOM, reach: REACH };
const FAR: Keep = { room: TIGHT_ROOM, reach: FAR_REACH };

/** A place for a note, and the stroke from it. */
interface Place {
  x: number;
  y: number;
  face: Face;
  from: Point;
  to: Point;
  cost: number;
  /** Whether the stroke crosses nothing and the bracket is turned to no other element. */
  clean: boolean;
}

/** What a note's place and stroke are held against. */
interface Scene {
  hostRect: RectBounds;
  outline: Outline;
  /** Shapes a stroke may not cross, the note's element left out. */
  shapes: RectBounds[];
  /** Shapes and texts a note may not stand on. */
  solid: RectBounds[];
  /** Texts a stroke may not cross, the element's own caption included. */
  texts: RectBounds[];
  /** Elements a note's bracket may be taken to point at. */
  elements: RectBounds[];
  segments: Segment[];
  inside?: RectBounds;
  title?: RectBounds;
  nearest: number;
}

const isMeasured = (node: Node | undefined): node is Node =>
  node !== undefined &&
  [node.x, node.y, node.width, node.height].every(
    (value) => typeof value === 'number' && Number.isFinite(value)
  );

const faceOf = (node: Node): Face | undefined => {
  const face = node.metadata?.attachFace;
  return face === 'left' || face === 'right' ? face : undefined;
};

const boxAt = (node: Node, x: number, y: number): RectBounds => ({
  left: x - node.width! / 2,
  right: x + node.width! / 2,
  top: y - node.height! / 2,
  bottom: y + node.height! / 2,
});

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

const lengthOf = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** Whether segment a-b passes through a rectangle, for more than a pixel. */
export function strokeEntersRect(a: Point, b: Point, rect: RectBounds): boolean {
  if (rect.left >= rect.right || rect.top >= rect.bottom) {
    return false;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let low = 0;
  let high = 1;
  const steps: [number, number][] = [
    [-dx, a.x - rect.left],
    [dx, rect.right - a.x],
    [-dy, a.y - rect.top],
    [dy, rect.bottom - a.y],
  ];
  for (const [p, q] of steps) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) {
        return false;
      }
      continue;
    }
    const t = q / p;
    if (p < 0) {
      low = Math.max(low, t);
    } else {
      high = Math.min(high, t);
    }
    if (low > high) {
      return false;
    }
  }
  return (high - low) * Math.hypot(dx, dy) > 1;
}

/** Whether segments a-b and c-d cross, each through the other's inside. */
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const side = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0;
}

function distanceToSegment(p: Point, { a, b }: Segment): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const squared = dx * dx + dy * dy;
  const t = squared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function outlineOf(host: Node): Outline {
  if (!meetsAtVertices(host)) {
    return 'box';
  }
  return DIAMOND_SHAPES.test(String(host.shape ?? '')) ? 'diamond' : 'circle';
}

/** How far a point lies outside an element's drawn outline (negative inside). */
function outsideBy(rect: RectBounds, outline: Outline, p: Point): number {
  const rx = (rect.right - rect.left) / 2;
  const ry = (rect.bottom - rect.top) / 2;
  const dx = Math.abs(p.x - (rect.left + rect.right) / 2);
  const dy = Math.abs(p.y - (rect.top + rect.bottom) / 2);
  if (outline === 'diamond') {
    return ((dx / rx + dy / ry - 1) * rx * ry) / Math.hypot(rx, ry);
  }
  if (outline === 'circle') {
    return Math.hypot(dx, dy) - Math.min(rx, ry);
  }
  const ox = dx - rx;
  const oy = dy - ry;
  return ox > 0 || oy > 0 ? Math.hypot(Math.max(ox, 0), Math.max(oy, 0)) : Math.max(ox, oy);
}

/**
 * The points a stroke from `from` may end at on an element's outline: straight towards its
 * middle, and the middles of a diamond's sides or a circle's quarters; on a flat-sided element,
 * the nearest point of each side that faces `from`, clear of the corners, and the side's middle.
 */
function endsOnOutline(rect: RectBounds, outline: Outline, from: Point): Point[] {
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const rx = (rect.right - rect.left) / 2;
  const ry = (rect.bottom - rect.top) / 2;
  if (outline !== 'box') {
    const dx = from.x - cx;
    const dy = from.y - cy;
    const towards =
      outline === 'diamond'
        ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry || 1)
        : Math.min(rx, ry) / (Math.hypot(dx, dy) || 1);
    const k = outline === 'diamond' ? 0.5 : Math.SQRT1_2;
    const r =
      outline === 'diamond' ? { x: rx, y: ry } : { x: Math.min(rx, ry), y: Math.min(rx, ry) };
    return [
      { x: cx + dx * towards, y: cy + dy * towards },
      ...[-1, 1].flatMap((sx) =>
        [-1, 1].map((sy) => ({ x: cx + sx * r.x * k, y: cy + sy * r.y * k }))
      ),
    ];
  }
  const inX = Math.min(OFF_CORNER, rx);
  const inY = Math.min(OFF_CORNER, ry);
  const alongY = Math.min(Math.max(from.y, rect.top + inY), rect.bottom - inY);
  const alongX = Math.min(Math.max(from.x, rect.left + inX), rect.right - inX);
  const ends: Point[] = [];
  for (const x of from.x < rect.left ? [rect.left] : from.x > rect.right ? [rect.right] : []) {
    ends.push({ x, y: alongY }, { x, y: cy });
  }
  for (const y of from.y < rect.top ? [rect.top] : from.y > rect.bottom ? [rect.bottom] : []) {
    ends.push({ x: alongX, y }, { x: cx, y }, { x: cx - rx / 2, y }, { x: cx + rx / 2, y });
  }
  return ends;
}

/** Whether a stroke reaches the element from outside, meeting its outline only at its end. */
function reachesFromOutside(from: Point, to: Point, rect: RectBounds, outline: Outline): boolean {
  const length = lengthOf(from, to);
  const steps = Math.max(2, Math.ceil(length / SAMPLE));
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const p = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    if (lengthOf(p, to) > SAMPLE && outsideBy(rect, outline, p) < 0.5) {
      return false;
    }
  }
  return true;
}

/** Whether a stroke runs along one of the segments near it. */
function runsAlong(from: Point, to: Point, near: Segment[]): boolean {
  if (!near.length) {
    return false;
  }
  const length = lengthOf(from, to);
  const steps = Math.max(1, Math.ceil(length / SAMPLE));
  let beside = 0;
  let onTrack = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
    const d = Math.min(...near.map((s) => distanceToSegment(p, s)));
    beside = d < BESIDE ? beside + 1 : 0;
    onTrack = d < ON_TRACK ? onTrack + 1 : 0;
    if (
      (beside - 1) * (length / steps) > BESIDE_RUN ||
      (onTrack - 1) * (length / steps) > ON_TRACK_RUN
    ) {
      return true;
    }
  }
  return false;
}

/** How far a kept line's last leg is led on to meet its element's outline, at the most. */
const LEAD_ON = 60;

/**
 * Leads the last leg of a note's line on, along its own direction, to where it meets the drawn
 * outline of the note's element, when it ends short of it.
 */
function reachOutline({ edge, host, noteIsStart }: NoteLine): void {
  const rect = endpointRectOf(host) ?? rectOfNodeBounds(host);
  if (!rect) {
    return;
  }
  const outline = outlineOf(host);
  const points = noteIsStart ? edge.points : [...edge.points].reverse();
  const end = points[points.length - 1];
  const before = [...points].reverse().find((p) => lengthOf(p, end) > 0.5);
  if (!before || outsideBy(rect, outline, end) <= 0.5) {
    return;
  }
  const length = lengthOf(before, end);
  const step = { x: (end.x - before.x) / length, y: (end.y - before.y) / length };
  for (let d = 1; d <= LEAD_ON; d++) {
    const p = { x: end.x + step.x * d, y: end.y + step.y * d };
    if (outsideBy(rect, outline, p) <= 0.5) {
      // Every copy of the end moves, so that a doubled end stays doubled.
      for (const q of points) {
        if (lengthOf(q, end) <= 0.5 && q !== end) {
          q.x = p.x;
          q.y = p.y;
        }
      }
      end.x = p.x;
      end.y = p.y;
      return;
    }
  }
}

/** The note lines of a layout: an edge between a note and the element it is anchored to. */
function noteLinesOf(layout: LayoutData, byId: Map<string, Node>): NoteLine[] {
  const lines: NoteLine[] = [];
  for (const edge of (layout.edges ?? []) as RoutedEdge[]) {
    if (edge.isLayoutOnly || !edge.points || edge.points.length < 2) {
      continue;
    }
    const start = edge.start ? byId.get(edge.start) : undefined;
    const end = edge.end ? byId.get(edge.end) : undefined;
    for (const [note, host, noteIsStart] of [
      [start, end, true],
      [end, start, false],
    ] as const) {
      if (
        isMeasured(note) &&
        isMeasured(host) &&
        !host.isGroup &&
        faceOf(note) &&
        readAnchor(note)?.gap &&
        readAnchor(note)?.hostId === host.id
      ) {
        lines.push({ edge: edge as NoteLine['edge'], note, host, noteIsStart });
        break;
      }
    }
  }
  return lines;
}

/** Whether the bracket of a note at `box` is turned to another element more than to its own. */
function facesAnother(box: RectBounds, face: Face, hostRect: RectBounds, elements: RectBounds[]) {
  const strip =
    face === 'right'
      ? { left: box.right, right: box.right + FACING_REACH, top: box.top, bottom: box.bottom }
      : { left: box.left - FACING_REACH, right: box.left, top: box.top, bottom: box.bottom };
  const held = (r: RectBounds) =>
    Math.min(strip.right, r.right) > Math.max(strip.left, r.left)
      ? Math.max(0, Math.min(strip.bottom, r.bottom) - Math.max(strip.top, r.top))
      : 0;
  const own = held(hostRect);
  return elements.some((r) => {
    const hold = held(r);
    return hold >= FACING_HOLD && hold > own + FACING_MARGIN;
  });
}

/**
 * Places notes last and draws each one's line as one straight stroke; see the top of this file.
 * Data objects and data stores keep their place and their lines.
 */
export function placeNotesLast(
  layout: LayoutData,
  nodeByIdMap: Map<string, any>,
  direction?: string,
  { room = true }: { room?: boolean } = {}
): void {
  const nodes = layout.nodes ?? [];
  const byId = nodeByIdMap as Map<string, Node>;
  const lines = noteLinesOf(layout, byId);
  if (!lines.length) {
    return;
  }
  const isLane = isLaneIn(nodes);
  const pending = new Set<RoutedEdge>(lines.map((line) => line.edge));
  /** The strokes drawn so far, which later notes keep off as any flow. */
  const drawn: Segment[] = [];

  const sceneOf = ({ note, host, edge }: NoteLine): Scene => {
    const hostRect = endpointRectOf(host) ?? rectOfNodeBounds(host)!;
    const shapes: RectBounds[] = [];
    const solid: RectBounds[] = [];
    const texts: RectBounds[] = [];
    const elements: RectBounds[] = [];
    const noteBox = boxAt(note, note.x!, note.y!);
    for (const o of obstaclesOf(nodeByIdMap)) {
      if (o.id === note.id) {
        continue;
      }
      if (o.shape && o.id !== host.id) {
        shapes.push(o.shape);
        solid.push(o.shape);
        const other = byId.get(o.id);
        const size = Math.max(o.shape.right - o.shape.left, o.shape.bottom - o.shape.top);
        if (other && !faceOf(other) && size <= FRAME_SIZE && !holds(o.shape, noteBox)) {
          elements.push(o.shape);
        }
      }
      if (o.text) {
        texts.push(o.text);
        solid.push(o.text);
      }
    }
    const segments: Segment[] = [...drawn];
    for (const other of (layout.edges ?? []) as RoutedEdge[]) {
      if (other === edge || other.isLayoutOnly || pending.has(other) || !other.points) {
        continue;
      }
      other.points.forEach((p, i) => {
        if (i > 0 && lengthOf(other.points![i - 1], p) > 0.5) {
          segments.push({ a: other.points![i - 1], b: p });
        }
      });
    }
    const band = laneOf(host, byId, isLane);
    const bandBox = band && rectOfNodeBounds(band);
    return {
      hostRect,
      outline: outlineOf(host),
      shapes,
      solid,
      texts,
      elements,
      segments,
      inside: bandBox && inflateRect(bandBox, -12),
      title: band?.groupTitleRect as RectBounds | undefined,
      nearest: Math.max(NEAREST, (readAnchor(note)?.gap ?? 0) - 4),
    };
  };

  /** The cheapest stroke from a note at `box` that runs along no flow and through nothing. */
  const strokeFrom = (box: RectBounds, scene: Scene) => {
    const { hostRect, outline } = scene;
    const cx = (hostRect.left + hostRect.right) / 2;
    const cy = (hostRect.top + hostRect.bottom) / 2;
    // The bracket is turned to the element.
    const face: Face =
      box.right <= cx
        ? 'right'
        : box.left >= cx
          ? 'left'
          : Math.abs(box.right - cx) <= Math.abs(box.left - cx)
            ? 'right'
            : 'left';
    const x = face === 'right' ? box.right : box.left;
    const low = box.top + BRACKET_END;
    const high = Math.max(low, box.bottom - BRACKET_END);
    const height = high - low;
    const ys = [
      Math.min(Math.max(cy, low), high),
      low,
      low + height / 4,
      low + height / 2,
      low + (3 * height) / 4,
      high,
    ];
    const own = inflateRect(box, -2);
    let best: { from: Point; to: Point; cost: number; crossings: number } | undefined;
    ys.forEach((y, i) => {
      const from = { x, y };
      endsOnOutline(hostRect, outline, from).forEach((to, j) => {
        const length = lengthOf(from, to);
        const extra = i === 0 && j === 0 ? 0 : OTHER_POINT_COST;
        if (length < 6 || (best && length + extra >= best.cost)) {
          return;
        }
        if (
          strokeEntersRect(from, to, own) ||
          !reachesFromOutside(from, to, hostRect, outline) ||
          scene.shapes.some((r) => strokeEntersRect(from, to, inflateRect(r, SHAPE_ROOM))) ||
          scene.texts.some((r) => strokeEntersRect(from, to, inflateRect(r, TEXT_ROOM)))
        ) {
          return;
        }
        const reach = {
          left: Math.min(from.x, to.x) - BESIDE,
          right: Math.max(from.x, to.x) + BESIDE,
          top: Math.min(from.y, to.y) - BESIDE,
          bottom: Math.max(from.y, to.y) + BESIDE,
        };
        const near = scene.segments.filter(
          ({ a, b }) =>
            Math.max(a.x, b.x) >= reach.left &&
            Math.min(a.x, b.x) <= reach.right &&
            Math.max(a.y, b.y) >= reach.top &&
            Math.min(a.y, b.y) <= reach.bottom
        );
        if (runsAlong(from, to, near)) {
          return;
        }
        const crossings = near.filter(({ a, b }) => crosses(from, to, a, b)).length;
        const cost = length + extra + CROSSING_COST * crossings;
        if (!best || cost < best.cost) {
          best = { from, to, cost, crossings };
        }
      });
    });
    return best && { ...best, face };
  };

  /** A note's place at x, y and its stroke, unless it stands on something or has no stroke. */
  const placeAt = (
    note: Node,
    scene: Scene,
    x: number,
    y: number,
    limit = Infinity,
    { room, reach }: Keep = FULL
  ) => {
    const box = boxAt(note, x, y);
    const gap = gapBetween(box, scene.hostRect);
    if (gap < scene.nearest || gap > reach || gap >= limit) {
      return undefined;
    }
    if (
      (scene.inside && !holds(scene.inside, box)) ||
      (scene.title && rectsOverlap(scene.title, box)) ||
      scene.solid.some((r) => rectsOverlap(inflateRect(r, room), box))
    ) {
      return undefined;
    }
    const grown = inflateRect(box, FLOW_ROOM);
    if (scene.segments.some(({ a, b }) => strokeEntersRect(a, b, grown))) {
      return undefined;
    }
    const stroke = strokeFrom(box, scene);
    if (!stroke) {
      return undefined;
    }
    const facing = facesAnother(box, stroke.face, scene.hostRect, scene.elements);
    const place: Place = {
      x,
      y,
      face: stroke.face,
      from: stroke.from,
      to: stroke.to,
      cost: stroke.cost + (facing ? FACING_COST : 0),
      clean: stroke.crossings === 0 && !facing,
    };
    return place;
  };

  /**
   * Where a note is best placed now: where it is, if that is clean, or the cheapest place. Each
   * place keeps the room `keep` asks for, and stands within its reach.
   */
  const search = (line: NoteLine, keep = FULL) => {
    const { note } = line;
    const { reach } = keep;
    const scene = sceneOf(line);
    const here = placeAt(note, scene, note.x!, note.y!, Infinity, keep);
    if (here?.clean) {
      return here;
    }
    const { hostRect } = scene;
    const w = note.width!;
    const h = note.height!;
    const hx = (hostRect.left + hostRect.right) / 2;
    const hy = (hostRect.top + hostRect.bottom) / 2;
    const xs = new Set<number>();
    const ys = new Set<number>();
    for (let d = -reach - w / 2; d <= reach + w / 2; d += STEP) {
      xs.add(Math.round(hx + d));
    }
    for (let d = -reach - h / 2; d <= reach + h / 2; d += STEP) {
      ys.add(Math.round(hy + d));
    }
    // In line with the element's sides, and with the bracket over it.
    const nearest = scene.nearest + 4;
    for (const x of [hostRect.left - nearest - w / 2, hostRect.right + nearest + w / 2]) {
      xs.add(x);
    }
    for (const x of [hx + w / 2 - 3, hx - w / 2 + 3, hx + w / 2 + 14, hx - w / 2 - 14]) {
      xs.add(x);
    }
    for (const y of [hostRect.top - nearest - h / 2, hostRect.bottom + nearest + h / 2, hy]) {
      ys.add(y);
    }
    for (const y of [hy - h / 2 + 12, hy + h / 2 - 12]) {
      ys.add(y);
    }
    // Nearest first: a stroke is no shorter than the gap it spans.
    const places = [...xs]
      .flatMap((x) => [...ys].map((y) => ({ x, y, gap: gapBetween(boxAt(note, x, y), hostRect) })))
      .filter(({ gap }) => gap >= scene.nearest && gap <= reach)
      .sort((a, b) => a.gap - b.gap);
    let best: Place | undefined;
    for (const { x, y, gap } of places) {
      if (best && gap >= best.cost) {
        break;
      }
      const place = placeAt(note, scene, x, y, best?.cost, keep);
      if (place && (!best || place.cost < best.cost)) {
        best = place;
      }
    }
    if (here && (!best || best.cost >= here.cost - MOVE_GAIN)) {
      return here;
    }
    return best;
  };

  // Room first, for each note that finds no place, while every line is as the passes left it.
  // A note that finds one stands there already, so that the notes after it see it where it will
  // be: two notes of one element would otherwise both take the place nearest it.
  const across = direction === 'LR' || direction === 'RL' ? 'y' : 'x';
  const [near, far] = across === 'y' ? (['top', 'bottom'] as const) : (['left', 'right'] as const);
  for (const line of lines) {
    if (!room) {
      break;
    }
    const place = search(line);
    if (place) {
      line.note.x = place.x;
      line.note.y = place.y;
    } else if (!isCleanWhereItIs(line)) {
      makeRoomFor(line);
    }
  }

  for (const line of lines) {
    pending.delete(line.edge);
    // A note that finds no place with the full room round it takes one nearer the things round
    // it, then one further from its element, rather than keep a line drawn for it before the
    // flows were final.
    const place = search(line) ?? search(line, TIGHT) ?? search(line, FAR);
    if (!place) {
      // Keeps the place and the line it had, its last leg led on to the element's outline: the
      // line is no longer taken to a vertex as a flow's would be.
      reachOutline(line);
      line.edge.points.forEach((p, i, all) => {
        if (i > 0) {
          drawn.push({ a: all[i - 1], b: p });
        }
      });
      continue;
    }
    const { note, edge, noteIsStart } = line;
    note.x = place.x;
    note.y = place.y;
    note.metadata!.attachFace = place.face;
    // Both ends doubled, so that the renderer draws them where they are.
    const stroke = [place.from, { ...place.from }, place.to, { ...place.to }];
    edge.points = noteIsStart ? stroke : stroke.reverse();
    drawn.push({ a: place.from, b: place.to });
  }

  /**
   * Whether a note stands clear of every shape and text where it is and has a clean stroke from
   * there, only nearer them than the full room. Such a note is not given room: room that only
   * spaces out a note that is already clean makes the drawing larger and nothing better.
   */
  function isCleanWhereItIs(line: NoteLine): boolean {
    const { note } = line;
    return !!placeAt(note, sceneOf(line), note.x!, note.y!, Infinity, TIGHT)?.clean;
  }

  /**
   * Opens room beside a note's element, on the side across the flow where a strip can go in
   * nearest, then on the other side, and keeps the first that gives the note a place.
   */
  function makeRoomFor(line: NoteLine): void {
    const { note, host } = line;
    const band = laneOf(host, byId, isLane);
    const extent = across === 'y' ? note.height! : note.width!;
    const by = extent + ROOM_MARGIN;
    const others = nodes.filter((other) => other !== note);
    const cutTowards = (towards: -1 | 1) => {
      const hostBox = rectOfNodeBounds(host)!;
      const bandBox = band && rectOfNodeBounds(band);
      const border = bandBox
        ? towards > 0
          ? bandBox[far] - 1
          : bandBox[near] + 1
        : towards > 0
          ? Infinity
          : -Infinity;
      const from = towards > 0 ? hostBox[far] + 1 : hostBox[near] - 1;
      const cut = freeCut(others, across, from, towards, border) ?? (bandBox ? border : from);
      return { cut, distance: Math.abs(cut - from) };
    };
    const sides = ([-1, 1] as const)
      .map((towards) => ({ towards, distance: cutTowards(towards).distance }))
      .sort((a, b) => a.distance - b.distance);
    // A flow that crosses the line there and back would grow by twice the room: a detour.
    const comesBackOver = (cut: number) =>
      ((layout.edges ?? []) as RoutedEdge[]).some(
        (edge) =>
          !edge.isLayoutOnly &&
          !pending.has(edge) &&
          (edge.points ?? []).filter(
            (p, i, all) => i > 0 && (all[i - 1][across] - cut) * (p[across] - cut) < 0
          ).length > 1
      );
    for (const { towards } of sides) {
      // The least room first: a note that stands half beside its neighbours needs a part of its
      // own extent only, and a whole strip for it would leave most of the strip empty.
      for (const part of ROOM_PARTS) {
        // Found again: the room made on one side may have moved the other.
        const { cut } = cutTowards(towards);
        if (comesBackOver(cut)) {
          break;
        }
        const strip = Math.ceil(by * part);
        openRoom(layout, across, cut, strip);
        const place = search(line);
        if (place) {
          // The note stands in its room at once, so that a note after it does not take the room.
          note.x = place.x;
          note.y = place.y;
          return;
        }
        openRoom(layout, across, cut + strip - 0.5, -strip);
      }
    }
  }
}
