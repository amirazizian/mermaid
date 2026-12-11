/**
 * Chooses the vertex an edge meets a pointed shape at (a diamond, a circle drawn smaller than its
 * box), and the route from that vertex to the rest of the edge.
 *
 * Each vertex an edge could take is tried with a few short ways of joining the edge's route from
 * there: straight on, one turn, or two turns, onto any point of the route. Each way is costed by
 * its length, its turns, the shapes and texts it crosses and the other edges it crosses or runs
 * along, and an edge takes the vertex whose best way costs least. A node that asks for one line
 * per vertex gets the assignment of its edges to distinct vertices that costs least in all.
 */
import { dedupeConsecutivePoints, simplifyPolyline } from './geometry.js';
import type { Point, RectBounds } from './geometry.js';

export type VertexSide = 'top' | 'bottom' | 'left' | 'right';
export const VERTEX_SIDES: readonly VertexSide[] = ['top', 'bottom', 'left', 'right'];

/** How far a line runs out of a vertex before it turns. */
export const VERTEX_STUB = 12;

/** What a turn costs, in pixels of length. */
export const BEND_COST = 30;
/** What crossing a shape costs: a way that does is used only when every way does. */
const SHAPE_COST = 100_000;
/** What crossing a text (a caption or another edge's label) costs. */
export const TEXT_COST = 250;
/** What crossing another edge costs. */
export const CROSSING_COST = 250;
/** What running along another edge costs, per pixel shared. */
export const SHARED_TRACK_COST = 6;
/** What running along another shape's side, closer than HUG_GAP, costs, and per pixel. */
const HUG_COST = 120;
const HUG_GAP = 16;
/** A way closer than this along another shape's side costs TOUCH_COST on top. */
const TOUCH_GAP = 6;
const TOUCH_COST = 1000;
/** What running along the node's own shape, closer than OWN_HUG_GAP, costs. */
const OWN_HUG_COST = 40;
const OWN_HUG_GAP = 24;
/**
 * What taking the bottom vertex of a node that writes its caption below costs. The caption can
 * move aside, so the vertex is not barred; it is used where it saves more than this.
 */
export const CAPTION_VERTEX_COST = 60;
/** What running on through the node's own caption costs: it moves aside afterwards. */
const OWN_CAPTION_COST = 20;

const EPS = 1e-6;
/** A way that meets a flat far end closer than this to a corner of it costs NEAR_CORNER_COST. */
const NEAR_CORNER = 24;
const NEAR_CORNER_COST = 40;
/** What a way costs that leaves its vertex away from where it ends, and turns back round. */
const TURNS_BACK_COST = 400;
/** The cosine of the angle (120 degrees) past which a way turns back round its node. */
const TURNS_BACK = -0.5;

export interface Obstacle {
  id: string;
  /** The drawn shape: a way through it is not taken while another way is clear. */
  shape?: RectBounds;
  /** A text, or the room round a shape it writes in: a way through it costs TEXT_COST. */
  text?: RectBounds;
}

export interface VertexContext {
  /** The node's drawn vertices. */
  vertexAt: (side: VertexSide) => Point | undefined;
  /** The node's own drawn shape, which a way must not run back through. */
  ownShape: RectBounds;
  /**
   * The shape the node sits on the border of (a boundary event's host), if any. A way must
   * leave on the outer side: not run along the border, nor under the host.
   */
  ownHost?: RectBounds;
  /** The node's id, whose caption room a way may leave through but not run on in. */
  ownId: string;
  obstacles: Obstacle[];
  /** Ids of obstacles a given edge may cross: its own node and its own label. */
  exempt: (edge: unknown) => Set<string>;
  /**
   * The id of a given edge's far end, whose caption the edge may cross and whose sides it should
   * keep as clear of as its own node's.
   */
  farEnd: (edge: unknown) => string | undefined;
  /** Routes of the other edges, to count crossings and shared track against. */
  otherRoutes: (edge: unknown) => Point[][];
  /** Extra cost of using a side, such as a caption below. */
  sideCost: (side: VertexSide) => number;
  /**
   * The free places a node's caption could move to off a line through it, by the node's id;
   * undefined when that is not known, and the caption is taken to be free to move.
   */
  captionPlaces?: (id: string) => RectBounds[] | undefined;
  /** The rect of the far end's node, where a way may arrive anywhere along the same face. */
  farRect?: (edge: unknown) => RectBounds | undefined;
}

export interface VertexWay {
  /** The side the way leaves towards, level or upright. */
  side: VertexSide;
  /**
   * The place on the outline the way meets the node at, where that is not the vertex of `side`:
   * the middle of a slanted side, named by the vertices it joins, as `bottom-right`.
   */
  port?: string;
  /** The route from the vertex outward to the far end. */
  points: Point[];
  cost: number;
}

const normalOf = (side: VertexSide): Point => {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 };
    case 'bottom':
      return { x: 0, y: 1 };
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
  }
};

const along = (p: Point, n: Point) => p.x * n.x + p.y * n.y;
const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });

function dropBacktracks(points: Point[]): Point[] {
  const out = [...points];
  let i = 1;
  while (i < out.length - 1) {
    const [a, b, c] = [out[i - 1], out[i], out[i + 1]];
    const flat = Math.abs(a.y - b.y) < EPS && Math.abs(b.y - c.y) < EPS;
    const upright = Math.abs(a.x - b.x) < EPS && Math.abs(b.x - c.x) < EPS;
    const backtracks =
      (flat && (b.x - a.x) * (c.x - b.x) < 0) || (upright && (b.y - a.y) * (c.y - b.y) < 0);
    if (backtracks) {
      out.splice(i, 1);
      i = Math.max(1, i - 1);
      continue;
    }
    i++;
  }
  return out;
}

export const tidy = (points: Point[]): Point[] =>
  simplifyPolyline(dropBacktracks(dedupeConsecutivePoints(points, 1e-3)));

const isOrthogonal = (points: Point[]) =>
  points.every(
    (p, i) =>
      i === 0 || Math.abs(p.x - points[i - 1].x) < EPS || Math.abs(p.y - points[i - 1].y) < EPS
  );

export const lengthOf = (points: Point[]) =>
  points.reduce(
    (sum, p, i) =>
      i === 0 ? sum : sum + Math.abs(p.x - points[i - 1].x) + Math.abs(p.y - points[i - 1].y),
    0
  );

export function bendsOf(points: Point[]): number {
  let bends = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1];
    const b = points[i];
    const c = points[i + 1];
    const firstHorizontal = Math.abs(a.y - b.y) < EPS;
    const secondHorizontal = Math.abs(b.y - c.y) < EPS;
    if (firstHorizontal !== secondHorizontal) {
      bends++;
    }
  }
  return bends;
}

/** Whether segment a-b runs through the inside of rect (touching its border does not count). */
export function segmentEntersRect(a: Point, b: Point, rect: RectBounds, inset = 0.5): boolean {
  const left = rect.left + inset;
  const right = rect.right - inset;
  const top = rect.top + inset;
  const bottom = rect.bottom - inset;
  if (left >= right || top >= bottom) {
    return false;
  }
  return (
    Math.max(a.x, b.x) > left &&
    Math.min(a.x, b.x) < right &&
    Math.max(a.y, b.y) > top &&
    Math.min(a.y, b.y) < bottom
  );
}

/** What running along the host's side costs a way from a node on the host's border. */
const HOST_HUG_COST = 300;
/** How far outside its host's border a way from a node on that border still runs along it. */
const ON_HOST_BORDER = 1.5;

/** How far inside a side a run along it still counts as on it. */
const ON_BORDER = 0.5;

/** Whether segment a-b runs along a side of rect, on it or outside it closer than `gap`. */
export function segmentHugsRect(a: Point, b: Point, rect: RectBounds, gap: number): boolean {
  const horizontal = Math.abs(a.y - b.y) < EPS;
  const vertical = Math.abs(a.x - b.x) < EPS;
  const minLength = 12;
  if (horizontal) {
    const overlap =
      Math.min(Math.max(a.x, b.x), rect.right) - Math.max(Math.min(a.x, b.x), rect.left);
    const nearTop = a.y <= rect.top + ON_BORDER && rect.top - a.y < gap;
    const nearBottom = a.y >= rect.bottom - ON_BORDER && a.y - rect.bottom < gap;
    return overlap > minLength && (nearTop || nearBottom);
  }
  if (vertical) {
    const overlap =
      Math.min(Math.max(a.y, b.y), rect.bottom) - Math.max(Math.min(a.y, b.y), rect.top);
    const nearLeft = a.x <= rect.left + ON_BORDER && rect.left - a.x < gap;
    const nearRight = a.x >= rect.right - ON_BORDER && a.x - rect.right < gap;
    return overlap > minLength && (nearLeft || nearRight);
  }
  return false;
}

/** How long segment a-b runs beside rect, along the side it runs by. */
function besideLength(a: Point, b: Point, rect: RectBounds): number {
  return Math.abs(a.y - b.y) < EPS
    ? Math.max(
        0,
        Math.min(Math.max(a.x, b.x), rect.right) - Math.max(Math.min(a.x, b.x), rect.left)
      )
    : Math.max(
        0,
        Math.min(Math.max(a.y, b.y), rect.bottom) - Math.max(Math.min(a.y, b.y), rect.top)
      );
}

function strictlyCross(a1: Point, b1: Point, a2: Point, b2: Point): boolean {
  const h1 = Math.abs(a1.y - b1.y) < EPS;
  const h2 = Math.abs(a2.y - b2.y) < EPS;
  if (h1 === h2) {
    return false;
  }
  const [h, v] = h1
    ? [
        [a1, b1],
        [a2, b2],
      ]
    : [
        [a2, b2],
        [a1, b1],
      ];
  const y = h[0].y;
  const x = v[0].x;
  return (
    x > Math.min(h[0].x, h[1].x) + 0.5 &&
    x < Math.max(h[0].x, h[1].x) - 0.5 &&
    y > Math.min(v[0].y, v[1].y) + 0.5 &&
    y < Math.max(v[0].y, v[1].y) - 0.5
  );
}

/** How long two segments run along one track, or closer than `near` beside each other. */
export function sharedLength(a1: Point, b1: Point, a2: Point, b2: Point, near = 3): number {
  if (Math.abs(a1.y - b1.y) < EPS && Math.abs(a2.y - b2.y) < EPS && Math.abs(a1.y - a2.y) < near) {
    return Math.max(
      0,
      Math.min(Math.max(a1.x, b1.x), Math.max(a2.x, b2.x)) -
        Math.max(Math.min(a1.x, b1.x), Math.min(a2.x, b2.x))
    );
  }
  if (Math.abs(a1.x - b1.x) < EPS && Math.abs(a2.x - b2.x) < EPS && Math.abs(a1.x - a2.x) < near) {
    return Math.max(
      0,
      Math.min(Math.max(a1.y, b1.y), Math.max(a2.y, b2.y)) -
        Math.max(Math.min(a1.y, b1.y), Math.min(a2.y, b2.y))
    );
  }
  return 0;
}

/** Crossings and shared track between two routes. */
export function conflictCost(route: Point[], other: Point[]): number {
  let cost = 0;
  for (let i = 0; i < route.length - 1; i++) {
    for (let j = 0; j < other.length - 1; j++) {
      if (strictlyCross(route[i], route[i + 1], other[j], other[j + 1])) {
        cost += CROSSING_COST;
      }
      cost += SHARED_TRACK_COST * sharedLength(route[i], route[i + 1], other[j], other[j + 1]);
    }
  }
  return cost;
}

/** Two lines that cross and also run this close beside each other, this long, are followed into each other. */
const TANGLE_BESIDE = 8;
const TANGLE_LENGTH = 24;
/**
 * What a way costs that tangles with another route so: half of what crossing a shape does, as the
 * last look at the routes counts the two (see `misleadingScore`). A way that tangles is then
 * still taken before one through a shape, and is left to that last look to route afresh.
 */
const TANGLE_COST = SHAPE_COST / 2;

/** The box between two segments along the stretch they run closer than `near` beside each other. */
function besideBox(a1: Point, b1: Point, a2: Point, b2: Point, near: number): RectBounds {
  const level = Math.abs(a1.y - b1.y) < EPS;
  const [along, across] = level ? (['x', 'y'] as const) : (['y', 'x'] as const);
  const from = Math.max(Math.min(a1[along], b1[along]), Math.min(a2[along], b2[along])) - near;
  const to = Math.min(Math.max(a1[along], b1[along]), Math.max(a2[along], b2[along])) + near;
  const low = Math.min(a1[across], a2[across]) - near;
  const high = Math.max(a1[across], a2[across]) + near;
  return level
    ? { left: from, right: to, top: low, bottom: high }
    : { left: low, right: high, top: from, bottom: to };
}

/** Two segments closer than this lie on one track. */
const ON_TRACK = 3;

/**
 * Whether the stretch of a line from its point `i` lies on the track through `on`, and the line
 * comes to it from one side of that track and leaves it to the other.
 */
function passesThrough(line: Point[], i: number, on: Point): boolean {
  const [before, a, b, after] = [line[i - 1], line[i], line[i + 1], line[i + 2]];
  if (!before || !after) {
    return false;
  }
  const across = Math.abs(a.y - b.y) < EPS ? 'y' : 'x';
  const [from, to] = [before[across] - on[across], after[across] - on[across]];
  return (
    Math.abs(a[across] - on[across]) < ON_TRACK &&
    from * to < 0 &&
    Math.min(Math.abs(from), Math.abs(to)) >= ON_TRACK
  );
}

/**
 * Whether a route passes from one side of another to its other side along a stretch the two
 * share: a crossing that cannot be seen, however short the stretch is. The last look at the
 * routes takes it for a tangle (see `misleadingScore`); where a vertex is chosen it costs what
 * the shared stretch does, as most of a route is not the choice of the vertex.
 */
export function crossesAlongATrack(route: Point[], other: Point[]): boolean {
  for (let i = 0; i < route.length - 1; i++) {
    for (let j = 0; j < other.length - 1; j++) {
      if (
        sharedLength(route[i], route[i + 1], other[j], other[j + 1], ON_TRACK) > 0 &&
        (passesThrough(route, i, other[j]) || passesThrough(other, j, route[i]))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * What a route costs that runs close beside another and crosses it where that stretch ends: the
 * crossing is hidden in what looks like one line, and a reader follows one line into the other.
 * A crossing elsewhere along the two is plain to see, and costs what any crossing does.
 */
export function tangleCost(route: Point[], other: Point[]): number {
  const crossings: Point[] = [];
  const runs: { box: RectBounds; length: number }[] = [];
  for (let i = 0; i < route.length - 1; i++) {
    for (let j = 0; j < other.length - 1; j++) {
      const [a, b, c, d] = [route[i], route[i + 1], other[j], other[j + 1]];
      if (strictlyCross(a, b, c, d)) {
        crossings.push(Math.abs(a.y - b.y) < EPS ? { x: c.x, y: a.y } : { x: a.x, y: c.y });
        continue;
      }
      const length = sharedLength(a, b, c, d, TANGLE_BESIDE);
      if (length > 0) {
        runs.push({ box: besideBox(a, b, c, d, TANGLE_BESIDE), length });
      }
    }
  }
  if (!crossings.length) {
    return 0;
  }
  let beside = 0;
  for (const { box, length } of runs) {
    if (
      crossings.some((p) => p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom)
    ) {
      beside += length;
    }
  }
  return beside > TANGLE_LENGTH ? TANGLE_COST : 0;
}

/** Two lines closer than this look like one, and may do so for this long, as where they cross. */
const ONE_TRACK = 5;
const ONE_TRACK_SLACK = 8;
/** What two lines on one track cost that have no end in common, and the length at which twice that. */
const ONE_TRACK_COST = SHAPE_COST / 2;
const LONG_TRACK = 100;

/**
 * What two routes cost that run on one track and have no end in common, as a line that arrives
 * at a node and one that leaves it: a reader takes the one for the other. Counted as the last
 * look at the routes counts it, from half of what crossing a shape costs up to as much.
 */
export function oneTrackCost(route: Point[], other: Point[]): number {
  let shared = 0;
  for (let i = 0; i < route.length - 1; i++) {
    for (let j = 0; j < other.length - 1; j++) {
      shared += sharedLength(route[i], route[i + 1], other[j], other[j + 1], ONE_TRACK);
    }
  }
  return shared > ONE_TRACK_SLACK ? ONE_TRACK_COST * (1 + Math.min(1, shared / LONG_TRACK)) : 0;
}

/** The cost of a way, against the shapes, texts and other routes round it. */
export function costOfWay(
  points: Point[],
  context: VertexContext,
  edge: unknown,
  others: Point[][]
): number {
  let cost = lengthOf(points) + BEND_COST * bendsOf(points);
  const exempt = context.exempt(edge);
  const farEnd = context.farEnd(edge);
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (
      segmentEntersRect(a, b, context.ownShape) ||
      (context.ownHost && segmentEntersRect(a, b, context.ownHost, -ON_HOST_BORDER))
    ) {
      cost += SHAPE_COST;
    } else if (segmentHugsRect(a, b, context.ownShape, OWN_HUG_GAP)) {
      cost += OWN_HUG_COST;
    }
    // Along the host's side, a way from a node on its border reads as the host's own line.
    if (context.ownHost && segmentHugsRect(a, b, context.ownHost, OWN_HUG_GAP)) {
      cost += HOST_HUG_COST + lengthOf([a, b]);
    }
    for (const obstacle of context.obstacles) {
      if (obstacle.id === context.ownId) {
        // The way leaves through the node's own caption room, and may run on in it for a
        // little: the caption moves off the line once the lines are drawn, to a free place the
        // way keeps clear of. With no such place it stays on the line.
        if (obstacle.text && segmentEntersRect(a, b, obstacle.text)) {
          if (!captionCanMove(points, context.captionPlaces?.(context.ownId))) {
            cost += TEXT_COST;
          } else if (i > 0) {
            cost += OWN_CAPTION_COST;
          }
        }
        continue;
      }
      if (exempt.has(obstacle.id)) {
        continue;
      }
      if (obstacle.shape && segmentEntersRect(a, b, obstacle.shape)) {
        cost += SHAPE_COST;
      } else if (
        obstacle.text &&
        segmentEntersRect(a, b, obstacle.text) &&
        (obstacle.id !== farEnd || !captionCanMove(points, context.captionPlaces?.(farEnd)))
      ) {
        // The far end's caption moves off the line like the node's own, where it can.
        cost += TEXT_COST;
      } else if (obstacle.shape && segmentHugsRect(a, b, obstacle.shape, HUG_GAP)) {
        // Per pixel of the stretch that runs beside the shape, not of the whole segment.
        cost += HUG_COST + besideLength(a, b, obstacle.shape);
        // Closer still, the line reads as the shape's own border.
        if (segmentHugsRect(a, b, obstacle.shape, TOUCH_GAP)) {
          cost += TOUCH_COST;
        }
      } else if (
        obstacle.id === farEnd &&
        obstacle.shape &&
        i < points.length - 2 &&
        segmentHugsRect(a, b, obstacle.shape, OWN_HUG_GAP)
      ) {
        cost += OWN_HUG_COST;
      }
    }
  }
  for (const other of others) {
    cost += conflictCost(points, other) + tangleCost(points, other);
  }
  const farRect = context.farRect?.(edge);
  if (farRect && nearACorner(points[points.length - 1], farRect)) {
    cost += NEAR_CORNER_COST;
  }
  // A way that leaves the vertex facing away from where it ends, more than TURNS_BACK from
  // it as seen from the node's centre, turns back round the node.
  if (points.length >= 2) {
    const centre = {
      x: (context.ownShape.left + context.ownShape.right) / 2,
      y: (context.ownShape.top + context.ownShape.bottom) / 2,
    };
    const out = sub(points[0], centre);
    const toFar = sub(points[points.length - 1], centre);
    const lengths = Math.hypot(out.x, out.y) * Math.hypot(toFar.x, toFar.y);
    if (lengths > 0 && (out.x * toFar.x + out.y * toFar.y) / lengths < TURNS_BACK) {
      cost += TURNS_BACK_COST;
    }
  }
  return cost;
}

/** Whether a caption has a place to move to, among `places`, that the way keeps clear of. */
function captionCanMove(points: Point[], places: RectBounds[] | undefined): boolean {
  return (
    places === undefined ||
    places.some((place) =>
      points.every((p, i) => i === 0 || !segmentEntersRect(points[i - 1], p, place, 3))
    )
  );
}

/** Whether `p`, on a side of `rect`, is closer than NEAR_CORNER to one of its corners. */
function nearACorner(p: Point, rect: RectBounds): boolean {
  const onSide =
    Math.abs(p.x - rect.left) < 0.5 || Math.abs(p.x - rect.right) < 0.5
      ? [p.y - rect.top, rect.bottom - p.y]
      : Math.abs(p.y - rect.top) < 0.5 || Math.abs(p.y - rect.bottom) < 0.5
        ? [p.x - rect.left, rect.right - p.x]
        : undefined;
  return onSide !== undefined && Math.min(...onSide) < NEAR_CORNER - 0.5;
}

/**
 * The ways from `vertex`, leaving along `side`, onto the route `route` (ordered from the node
 * outward; its first point is where it meets the node now and is replaced). `kept` is a way that
 * keeps most of the route, offered as one more way when it leaves and arrives soundly.
 */
export function waysFromVertex(
  vertex: Point,
  side: VertexSide,
  route: Point[],
  farRect?: RectBounds,
  kept?: Point[],
  levels: number[] = []
): Point[][] {
  const n = normalOf(side);
  const vertical = n.x === 0;
  const far = route[route.length - 1];
  const beforeFar = route[route.length - 2];
  const lastDirection = beforeFar ? sub(far, beforeFar) : undefined;
  const ways: Point[][] = [];

  const ahead = (p: Point) => along(sub(p, vertex), n);
  const projectAlong = (p: Point): Point =>
    vertical ? { x: vertex.x, y: p.y } : { x: p.x, y: vertex.y };

  for (let k = 1; k < route.length; k++) {
    const target = route[k];
    const rest = route.slice(k + 1);
    const distance = ahead(target);
    if (distance < VERTEX_STUB) {
      continue;
    }
    const corner = projectAlong(target);
    // Straight on, or one turn at `corner`.
    ways.push([vertex, corner, target, ...rest]);
    // Two turns: out to halfway, across, and on along the same axis.
    const half = distance / 2;
    const mid = { x: vertex.x + n.x * half, y: vertex.y + n.y * half };
    const across = vertical ? { x: target.x, y: mid.y } : { x: mid.x, y: target.y };
    ways.push([vertex, mid, across, target, ...rest]);
  }
  // Out to a given level (past a caption, say), across, and back or on to a point of the route.
  for (const level of levels) {
    const out = { x: vertex.x + n.x * level, y: vertex.y + n.y * level };
    for (let k = 1; k < route.length; k++) {
      const target = route[k];
      const across = vertical ? { x: target.x, y: out.y } : { x: out.x, y: target.y };
      ways.push([vertex, out, across, target, ...route.slice(k + 1)]);
    }
  }

  // Ways that end on another face of a flat far end: straight on into it where the vertex lines
  // up with it, or one turn into the face nearest the vertex.
  const freeEnds: Point[][] = [];
  if (farRect) {
    const lo = vertical ? farRect.left : farRect.top;
    const hi = vertical ? farRect.right : farRect.bottom;
    const cross = vertical ? vertex.x : vertex.y;
    const nearFace = (r: RectBounds) =>
      n.y > 0 ? r.top : n.y < 0 ? r.bottom : n.x > 0 ? r.left : r.right;
    const centre = { x: (farRect.left + farRect.right) / 2, y: (farRect.top + farRect.bottom) / 2 };
    const toFace = along(
      sub(
        vertical ? { x: vertex.x, y: nearFace(farRect) } : { x: nearFace(farRect), y: vertex.y },
        vertex
      ),
      n
    );
    if (cross > lo + 4 && cross < hi - 4 && toFace >= VERTEX_STUB) {
      freeEnds.push([
        vertex,
        vertical ? { x: vertex.x, y: nearFace(farRect) } : { x: nearFace(farRect), y: vertex.y },
      ]);
    }
    // One turn into the face: at its middle, or a quarter along either way, which keeps clear
    // of another edge at the middle.
    const span = vertical ? farRect.bottom - farRect.top : farRect.right - farRect.left;
    // ...and as near the vertex as the face allows, for a short L.
    const [faceLo, faceHi] = vertical
      ? [farRect.top, farRect.bottom]
      : [farRect.left, farRect.right];
    const near =
      Math.min(
        faceHi - NEAR_CORNER,
        Math.max(
          faceLo + NEAR_CORNER,
          (vertical ? vertex.y : vertex.x) + (vertical ? n.y : n.x) * 2 * VERTEX_STUB
        )
      ) - (vertical ? centre.y : centre.x);
    for (const offset of [0, -span / 4, span / 4, near]) {
      const at = vertical
        ? { x: centre.x, y: centre.y + offset }
        : { x: centre.x + offset, y: centre.y };
      if (along(sub(at, vertex), n) < VERTEX_STUB || (cross >= lo && cross <= hi)) {
        continue;
      }
      const corner = vertical ? { x: vertex.x, y: at.y } : { x: at.x, y: vertex.y };
      const face = vertical
        ? { x: cross < lo ? farRect.left : farRect.right, y: at.y }
        : { x: at.x, y: cross < lo ? farRect.top : farRect.bottom };
      freeEnds.push([vertex, corner, face]);
    }
    // Out to a level (past a caption, say), then round into the middle of any face.
    const faces: { port: Point; out: Point }[] = [
      { port: { x: centre.x, y: farRect.top }, out: { x: 0, y: -1 } },
      { port: { x: centre.x, y: farRect.bottom }, out: { x: 0, y: 1 } },
      { port: { x: farRect.left, y: centre.y }, out: { x: -1, y: 0 } },
      { port: { x: farRect.right, y: centre.y }, out: { x: 1, y: 0 } },
    ];
    for (const level of levels) {
      const out = { x: vertex.x + n.x * level, y: vertex.y + n.y * level };
      for (const { port, out: m } of faces) {
        const faceAlongN = (m.x === 0) === vertical;
        if (faceAlongN) {
          // Across to the port's line, then straight into the face.
          const across = vertical ? { x: port.x, y: out.y } : { x: out.x, y: port.y };
          freeEnds.push([vertex, out, across, port]);
        } else {
          // Across to a stub off the face, along to the port's line, and into the face.
          const stub = { x: port.x + m.x * VERTEX_STUB * 2, y: port.y + m.y * VERTEX_STUB * 2 };
          const across = vertical ? { x: stub.x, y: out.y } : { x: out.x, y: stub.y };
          const turn = vertical ? { x: stub.x, y: port.y } : { x: port.x, y: stub.y };
          freeEnds.push([vertex, out, across, turn, port]);
        }
      }
    }
  }

  const valid: Point[][] = [];
  for (const way of kept ? [kept, ...ways] : ways) {
    // The way that keeps the route may leave by a shorter stub; the others turn a stub out.
    const minStub = way === kept ? 1 : VERTEX_STUB;
    const tidied = tidy(way);
    if (tidied.length < 2 || !isOrthogonal(tidied)) {
      continue;
    }
    // The way leaves the vertex outward, by at least a stub before it turns.
    const first = sub(tidied[1], tidied[0]);
    if (along(first, n) < minStub - EPS || Math.abs(vertical ? first.x : first.y) > EPS) {
      continue;
    }
    // It reaches the far end the way the route did.
    const end = tidied[tidied.length - 1];
    const prev = tidied[tidied.length - 2];
    if (Math.abs(end.x - far.x) > EPS || Math.abs(end.y - far.y) > EPS) {
      continue;
    }
    if (lastDirection) {
      const d = sub(end, prev);
      const sameDirection =
        (Math.abs(d.x) < EPS && Math.abs(lastDirection.x) < EPS && d.y * lastDirection.y > 0) ||
        (Math.abs(d.y) < EPS && Math.abs(lastDirection.y) < EPS && d.x * lastDirection.x > 0);
      if (!sameDirection) {
        continue;
      }
      const lastLength = Math.abs(end.x - prev.x) + Math.abs(end.y - prev.y);
      const routeLastLength = Math.abs(lastDirection.x) + Math.abs(lastDirection.y);
      if (way !== kept && lastLength < Math.min(VERTEX_STUB, routeLastLength) - EPS) {
        continue;
      }
    }
    valid.push(tidied);
  }
  // A way into a new face arrives by at least a stub, room for the arrowhead.
  const arrivesSquarely = (way: Point[]) => {
    const end = way[way.length - 1];
    const prev = way[way.length - 2];
    return Math.abs(end.x - prev.x) + Math.abs(end.y - prev.y) >= VERTEX_STUB - EPS;
  };
  // A way into a face leaves the vertex outward and meets the face from outside it.
  const soundFreeEnd = (way: Point[]) => {
    if (way.length < 2 || !isOrthogonal(way) || !arrivesSquarely(way)) {
      return false;
    }
    const first = sub(way[1], way[0]);
    if (along(first, n) < VERTEX_STUB - EPS || Math.abs(vertical ? first.x : first.y) > EPS) {
      return false;
    }
    const end = way[way.length - 1];
    const d = sub(end, way[way.length - 2]);
    return (
      !farRect ||
      (Math.abs(end.y - farRect.top) < EPS && d.y > 0) ||
      (Math.abs(end.y - farRect.bottom) < EPS && d.y < 0) ||
      (Math.abs(end.x - farRect.left) < EPS && d.x > 0) ||
      (Math.abs(end.x - farRect.right) < EPS && d.x < 0)
    );
  };
  return [...valid, ...freeEnds.map(tidy).filter(soundFreeEnd)];
}

/**
 * Picks a place on the outline for each contact. `options[i]` holds contact i's best way per
 * place, keyed by the place (a vertex's side, or a slanted side met at its middle); a place it
 * cannot use is missing, and a contact with no usable place gets none. With `distinct`, no two
 * contacts share a place while there are places enough. The ways chosen together are also costed
 * against each other, for crossings and shared track.
 */
export function assignSides(
  options: Map<string, VertexWay>[],
  distinct: boolean,
  pairCost?: (i: number, a: VertexWay, j: number, b: VertexWay) => number
): (VertexWay | undefined)[] {
  const best = (o: Map<string, VertexWay>, exclude: Set<string> = new Set()) =>
    [...o.values()].filter((w) => !exclude.has(placeOf(w))).sort((a, b) => a.cost - b.cost)[0];
  const usable = options.flatMap((o, i) => (o.size > 0 ? [i] : []));
  const result: (VertexWay | undefined)[] = options.map(() => undefined);
  // The places in a fixed order, vertices first, so that of two assignments that cost the same
  // the one met first is kept, whatever else is offered.
  const places = [...new Set(usable.flatMap((i) => [...options[i].keys()]))].sort(
    (a, b) => placeRank(a) - placeRank(b)
  );
  if (usable.length <= Math.max(VERTEX_SIDES.length, places.length)) {
    const chosen = cheapestAssignment(
      usable.map((i) => options[i]),
      places,
      distinct,
      (k, a, l, b) =>
        conflictCost(a.points, b.points) + (pairCost?.(usable[k], a, usable[l], b) ?? 0)
    );
    if (chosen) {
      usable.forEach((index, k) => (result[index] = chosen[k]));
      return result;
    }
  }
  // More contacts than places, or no assignment of distinct places: each in turn takes its best
  // place, a free one where it has one.
  const taken = new Set<string>();
  for (const index of usable) {
    const way = (distinct ? best(options[index], taken) : undefined) ?? best(options[index]);
    if (way) {
      taken.add(placeOf(way));
    }
    result[index] = way;
  }
  return result;
}

/** The place on the outline a way meets its node at. */
const placeOf = (way: VertexWay) => way.port ?? way.side;

const SLANTED_PLACES = ['top-right', 'bottom-right', 'bottom-left', 'top-left'];
const placeRank = (place: string) => {
  const vertex = VERTEX_SIDES.indexOf(place as VertexSide);
  return vertex >= 0 ? vertex : VERTEX_SIDES.length + SLANTED_PLACES.indexOf(place);
};

/**
 * The assignment of places to contacts that costs least in all, searched place by place in a
 * fixed order and cut short where it cannot beat the best found: every cost is zero or more.
 * Undefined when there is none.
 */
function cheapestAssignment(
  options: Map<string, VertexWay>[],
  places: string[],
  distinct: boolean,
  pairCost: (k: number, a: VertexWay, l: number, b: VertexWay) => number
): VertexWay[] | undefined {
  const count = options.length;
  const memo = new Map<string, number>();
  const pairOf = (k: number, a: VertexWay, l: number, b: VertexWay) => {
    const key = `${k}:${placeOf(a)}|${l}:${placeOf(b)}`;
    let cost = memo.get(key);
    if (cost === undefined) {
      cost = pairCost(k, a, l, b);
      memo.set(key, cost);
    }
    return cost;
  };
  // The least the contacts after each one can add, for cutting the search short.
  const least = options.map((o) => Math.min(...[...o.values()].map((w) => w.cost)));
  const leastAfter = least.map((_, k) => least.slice(k + 1).reduce((s, c) => s + c, 0));
  const ways: VertexWay[] = [];
  const held = new Set<string>();
  let chosen: VertexWay[] | undefined;
  let chosenCost = Number.POSITIVE_INFINITY;
  const beaten = (cost: number, k: number) => cost + leastAfter[k] >= chosenCost - 1e-6;
  const visit = (k: number, sofar: number) => {
    if (k === count) {
      chosenCost = sofar;
      chosen = [...ways];
      return;
    }
    for (const place of places) {
      const way = options[k].get(place);
      if (!way || (distinct && held.has(place))) {
        continue;
      }
      let cost = sofar + way.cost;
      for (let l = 0; l < k && !beaten(cost, k); l++) {
        cost += pairOf(l, ways[l], k, way);
      }
      if (beaten(cost, k)) {
        continue;
      }
      ways[k] = way;
      held.add(place);
      visit(k + 1, cost);
      held.delete(place);
    }
    ways.length = k;
  };
  visit(0, 0);
  return chosen;
}
