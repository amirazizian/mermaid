/**
 * The last look at the routes before they are drawn: an edge that would make a reader take the
 * diagram for another one is routed afresh, and every other edge is left exactly as it is.
 *
 * An edge misleads when it runs behind a shape it has nothing to do with (and then seems to start
 * or end there), runs under its own end or on its border, stops short of a shape it belongs to, or shares a track
 * with an edge it has no end in common with. The passes before this one each keep clear of some of
 * these and not of others, and a pass can bring back what an earlier one took out; this one looks
 * at what is left. A new route is taken only when less of the edge misleads.
 *
 * Like the rerouting of detours, this is done for edges with an end whose producer declared an
 * endpoint profile.
 */
import {
  commonGroupBox,
  GROUP_INSET,
  PORT_STUB,
  portsOf,
  searchRoute,
  segmentsOf,
} from './detourRerouting.js';
import type { Port } from './detourRerouting.js';
import {
  declaresEndpointProfile,
  endpointRectOf,
  labelNodeIdOf,
  meetsAtVertices,
  obstaclesOf,
} from './endpointClip.js';
import type { RoutedEdge } from './endpointClip.js';
import { dedupeConsecutivePoints, rectOfNodeBounds } from './geometry.js';
import type { Point, RectBounds } from './geometry.js';
import { foreignParticipantBoxes } from './participantLinks.js';
import { segmentEntersRect, segmentHugsRect, sharedLength } from './vertexPorts.js';
import type { Obstacle } from './vertexPorts.js';

/** A route may touch a shape this far in before it counts as running behind it. */
const TOUCH = 1.5;
/** A line this close along a shape's side runs on it. */
const ON_BORDER = 2;
const BESIDE_BORDER = 5;
/** Two lines closer than this look like one. */
const ONE_TRACK = 5;
/** Edges with no end in common may run along one track for this long, as where they cross. */
const SHARED_SLACK = 8;
/** A route this far from the shape it ends at stops short of it. */
const REACH = 3;
/** What a line at the wrong shape counts, and the length at which a shared track counts as much. */
const WRONG_SHAPE = 2;
const LONG_TRACK = 100;
/** How far inside the face it leaves by a line may start: a note's leaves just inside its bracket. */
const FACE_REACH = 4;
/** How often the edges are gone through: a new route can make room for another. */
const SWEEPS = 3;
/** Lines this far beside the tracks of other edges are offered to a new route. */
const BESIDE_TRACK = 14;
/**
 * How far past the box of the old route and its ends a new one may look for room, and how far it
 * runs out of a port before it turns and keeps inside its lane or pool: a narrow one has no room
 * for the usual.
 */
const TRIES = [
  { margin: PORT_STUB + 1, portStub: PORT_STUB, inset: GROUP_INSET },
  { margin: 90, portStub: PORT_STUB, inset: GROUP_INSET },
  { margin: 90, portStub: 14, inset: GROUP_INSET },
  { margin: 90, portStub: 10, inset: 2 },
];
/** What a port off the middle of its face costs, so that the middle is used while it is free. */
const SIDE_PORT_COST = 20;
/** The least length a face has for ports beside its middle, and how far off the middle they are. */
const SIDE_PORT_FACE = 60;
const SIDE_PORT_OFFSET = 0.25;
/** Sharing a track with an edge of the same source or target costs this share of what it does. */
const RELATED_TRACK = 0.25;
/** Sharing one with any other edge is what is to be repaired, and costs this many times as much. */
const UNRELATED_TRACK = 6;
/** What running along the edge's own source or target costs, per pixel. */
const OWN_HUG_COST = 40;
/** How far a port is to be from the shape at the edge's other end. */
const ENDS_APART = 10;
/** How far from a participant's corner a message may meet its border. */
const BAND_CORNER = 12;

interface End {
  id: string;
  node: any;
  rect: RectBounds;
  /** A pool or lane: a message may meet its border anywhere. */
  isBand: boolean;
}

interface Situation {
  ends: [End, End];
  /** The drawn shapes the edge has nothing to do with. */
  shapes: RectBounds[];
  texts: RectBounds[];
  /** The routes of the other edges, and whether they have an end in common with this one. */
  others: { points: Point[]; related: boolean }[];
}

const distanceTo = (p: Point, r: RectBounds): number =>
  Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));

const FACE_NORMALS: Record<string, Point | undefined> = {
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Whether a route that ends at `tip` ends at the face its node is met at, if it has only one. */
function isAtFace(tip: Point, { node, rect }: End): boolean {
  const face = node?.metadata?.attachFace as 'top' | 'bottom' | 'left' | 'right' | undefined;
  if (!face || !FACE_NORMALS[face]) {
    return true;
  }
  const across = FACE_NORMALS[face].x === 0 ? tip.y : tip.x;
  return Math.abs(across - rect[face]) <= FACE_REACH;
}

/**
 * How much of a route misleads. A line behind a shape or short of one counts twice as much as a
 * short track shared with another edge, and a longer shared track counts more.
 */
export function misleadingScore(points: Point[], { ends, shapes, others }: Situation): number {
  let score = 0;
  const enters = (rect: RectBounds) =>
    points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, rect, TOUCH));
  score += WRONG_SHAPE * shapes.filter(enters).length;
  // Right beside the border of another shape, a line reads as part of it.
  score += shapes.filter((rect) =>
    points.some((p, i) => i > 0 && segmentHugsRect(points[i - 1], p, rect, BESIDE_BORDER))
  ).length;
  for (const [i, end] of ends.entries()) {
    const tip = i === 0 ? points[0] : points[points.length - 1];
    if (distanceTo(tip, end.rect) > REACH || !isAtFace(tip, end)) {
      score += WRONG_SHAPE;
    }
    if (!end.isBand && enters(end.rect)) {
      score += WRONG_SHAPE;
    }
    // On the border of its own shape, a line cannot be told from it.
    if (points.some((p, j) => j > 0 && segmentHugsRect(points[j - 1], p, end.rect, ON_BORDER))) {
      score++;
    }
  }
  for (const other of others) {
    if (other.related) {
      continue;
    }
    let shared = 0;
    for (let i = 1; i < points.length; i++) {
      for (let j = 1; j < other.points.length; j++) {
        shared += sharedLength(
          points[i - 1],
          points[i],
          other.points[j - 1],
          other.points[j],
          ONE_TRACK
        );
      }
    }
    if (shared > SHARED_SLACK) {
      score += 1 + Math.min(1, shared / LONG_TRACK);
    }
  }
  return score;
}

/** The ports of a node, with ones beside the middle of each face for when that is taken. */
function nodePorts(end: End): Port[] {
  // A node that is met at one face only, such as a note at its bracket.
  const face = FACE_NORMALS[end.node?.metadata?.attachFace as string];
  const ports = portsOf(end.node, end.rect).filter(
    (port) => !face || (port.out.x === face.x && port.out.y === face.y)
  );
  if (meetsAtVertices(end.node)) {
    return ports;
  }
  const width = end.rect.right - end.rect.left;
  const height = end.rect.bottom - end.rect.top;
  const beside = ports.flatMap((port) => {
    const level = port.out.x === 0;
    const face = level ? width : height;
    const middle = level
      ? (end.rect.left + end.rect.right) / 2
      : (end.rect.top + end.rect.bottom) / 2;
    if (face < SIDE_PORT_FACE || Math.abs((level ? port.point.x : port.point.y) - middle) > 1) {
      return [];
    }
    return [-1, 1].map((side) => ({
      out: port.out,
      cost: SIDE_PORT_COST,
      point: level
        ? { x: port.point.x + side * SIDE_PORT_OFFSET * face, y: port.point.y }
        : { x: port.point.x, y: port.point.y + side * SIDE_PORT_OFFSET * face },
    }));
  });
  return [...ports, ...beside];
}

/** Places on a participant's borders: facing the ports of the other end, and beside `at`. */
function bandPorts(band: RectBounds, facing: Port[], at: { xs: number[]; ys: number[] }): Port[] {
  const within = (values: number[], lo: number, hi: number) => [
    ...new Set(values.filter((v) => v > lo + BAND_CORNER && v < hi - BAND_CORNER)),
  ];
  const xs = within([...facing.map((p) => p.point.x), ...at.xs], band.left, band.right);
  const ys = within([...facing.map((p) => p.point.y), ...at.ys], band.top, band.bottom);
  return [
    ...xs.flatMap((x) => [
      { point: { x, y: band.top }, out: { x: 0, y: -1 } },
      { point: { x, y: band.bottom }, out: { x: 0, y: 1 } },
    ]),
    ...ys.flatMap((y) => [
      { point: { x: band.left, y }, out: { x: -1, y: 0 } },
      { point: { x: band.right, y }, out: { x: 1, y: 0 } },
    ]),
  ];
}

function routeAfresh(
  old: Point[],
  situation: Situation,
  { margin, portStub, inset }: (typeof TRIES)[number],
  holder: RectBounds | undefined
): Point[] | undefined {
  const { ends, others } = situation;
  const boxes = ends.filter((e) => !e.isBand).map((e) => e.rect);
  const xs = [...old.map((p) => p.x), ...boxes.flatMap((r) => [r.left, r.right])];
  const ys = [...old.map((p) => p.y), ...boxes.flatMap((r) => [r.top, r.bottom])];
  const region = {
    left: Math.min(...xs) - margin,
    right: Math.max(...xs) + margin,
    top: Math.min(...ys) - margin,
    bottom: Math.max(...ys) + margin,
  };
  if (holder) {
    region.left = Math.max(region.left, holder.left + inset);
    region.right = Math.min(region.right, holder.right - inset);
    region.top = Math.max(region.top, holder.top + inset);
    region.bottom = Math.min(region.bottom, holder.bottom - inset);
  }
  const reaches = (r: RectBounds) =>
    r.right > region.left &&
    r.left < region.right &&
    r.bottom > region.top &&
    r.top < region.bottom;
  const shapes = situation.shapes.filter(reaches);
  const texts = situation.texts.filter(reaches);
  const tracks = [
    ...segmentsOf(others.filter((o) => !o.related).map((o) => o.points)).map((segment) => ({
      ...segment,
      weight: UNRELATED_TRACK,
    })),
    ...segmentsOf(others.filter((o) => o.related).map((o) => o.points)).map((segment) => ({
      ...segment,
      weight: RELATED_TRACK,
    })),
  ].filter(({ a, b }) =>
    reaches({
      left: Math.min(a.x, b.x) - 1,
      right: Math.max(a.x, b.x) + 1,
      top: Math.min(a.y, b.y) - 1,
      bottom: Math.max(a.y, b.y) + 1,
    })
  );
  const beside = (v: number) => [v - BESIDE_TRACK, v + BESIDE_TRACK];
  const extra = {
    xs: tracks.filter((t) => !t.horizontal).flatMap((t) => beside(t.a.x)),
    ys: tracks.filter((t) => t.horizontal).flatMap((t) => beside(t.a.y)),
  };
  const ports: (Port[] | undefined)[] = ends.map((e) => (e.isBand ? undefined : nodePorts(e)));
  const past = {
    xs: [...extra.xs, ...shapes.flatMap((r) => [r.left - 18, r.right + 18])],
    ys: [...extra.ys, ...shapes.flatMap((r) => [r.top - 18, r.bottom + 18])],
  };
  const [from, to] = ends.map((e, i) => ports[i] ?? bandPorts(e.rect, ports[1 - i] ?? [], past));
  const inRegion = (port: Port) =>
    port.point.x >= region.left &&
    port.point.x <= region.right &&
    port.point.y >= region.top &&
    port.point.y <= region.bottom;
  // Where the ends touch, as a boundary event does its task, a line between the sides that meet
  // would be too short to see.
  const apart = (list: Port[], other: RectBounds) => {
    const clear = list.filter((port) => distanceTo(port.point, other) > ENDS_APART);
    return clear.length ? clear : list;
  };
  return searchRoute(
    apart(from.filter(inRegion), ends[1].rect),
    apart(to.filter(inRegion), ends[0].rect),
    region,
    [ends[0].rect, ends[1].rect, ...shapes],
    texts,
    tracks,
    { ...extra, ownHug: OWN_HUG_COST, portStub, thinOut: true }
  );
}

/**
 * Doubles each end that lies on a participant or a note, for the renderer, which leaves a doubled
 * end in place and draws any other one from its neighbour, at a slant. A pass that takes a
 * route apart and joins it again drops the second point, so this is done once all of them ran.
 */
export function pinParticipantEnds(edges: unknown[], nodeByIdMap: Map<string, any>): void {
  for (const edge of edges as RoutedEdge[]) {
    const ends = [edge.start, edge.end].map((id) => (id ? nodeByIdMap.get(id) : undefined));
    if (edge.isLayoutOnly || !edge.points || !ends.some((node) => declaresEndpointProfile(node))) {
      continue;
    }
    const route = dedupeConsecutivePoints(edge.points, 1e-3);
    // A node met at one face only is drawn to like a participant.
    const [first, last] = ends.map((node) => Boolean(node?.isGroup || node?.metadata?.attachFace));
    if (route.length < 3 || (!first && !last)) {
      continue;
    }
    edge.points = [
      ...(first ? [{ ...route[0] }] : []),
      ...route,
      ...(last ? [{ ...route[route.length - 1] }] : []),
    ];
  }
}

/** Routes the edges that mislead afresh, where that takes away some of what misleads. */
export function repairMisleadingRoutes(edges: unknown[], nodeByIdMap: Map<string, any>): void {
  const routed = (edges as RoutedEdge[]).filter(
    (e) => !e.isLayoutOnly && e.points && e.points.length >= 2
  );
  const endOf = (id: string | undefined): End | undefined => {
    const node = id ? nodeByIdMap.get(id) : undefined;
    const isBand = Boolean(node?.isGroup);
    const rect = node && (isBand ? rectOfNodeBounds(node) : endpointRectOf(node));
    return id && rect ? { id, node, rect, isBand } : undefined;
  };
  const repairable = routed.flatMap((edge) => {
    const ends = [endOf(edge.start), endOf(edge.end)];
    const [src, dst] = ends;
    if (
      !src ||
      !dst ||
      src.id === dst.id ||
      (src.isBand && dst.isBand) ||
      !ends.some((end) => declaresEndpointProfile(end!.node))
    ) {
      return [];
    }
    return [{ edge, ends: [src, dst] as [End, End] }];
  });
  if (!repairable.length) {
    return;
  }
  const obstacles: Obstacle[] = obstaclesOf(nodeByIdMap);
  const nodes = [...nodeByIdMap.values()];
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    let changed = false;
    for (const { edge, ends } of repairable) {
      const exempt = new Set([ends[0].id, ends[1].id, labelNodeIdOf(edge)]);
      const inTheWay = obstacles.filter((o) => !exempt.has(o.id));
      const hasBand = ends.some((end) => end.isBand);
      const situation: Situation = {
        ends,
        shapes: [
          ...inTheWay.flatMap((o) => (o.shape ? [o.shape] : [])),
          ...(hasBand ? foreignParticipantBoxes(nodes, edge.start, edge.end) : []),
        ],
        texts: inTheWay.flatMap((o) => (o.text ? [o.text] : [])),
        others: routed
          .filter((e) => e !== edge)
          .map((e) => ({
            points: dedupeConsecutivePoints(e.points!, 1e-3),
            related: e.start === edge.start || e.end === edge.end,
          })),
      };
      const old = dedupeConsecutivePoints(edge.points!, 1e-3);
      let least = old.length < 2 ? Number.POSITIVE_INFINITY : misleadingScore(old, situation);
      if (least === 0) {
        continue;
      }
      const holder = hasBand ? undefined : commonGroupBox(ends[0].node, ends[1].node, nodeByIdMap);
      for (const attempt of TRIES) {
        const route = routeAfresh(old, situation, attempt, holder);
        const score = route && route.length >= 2 ? misleadingScore(route, situation) : least;
        if (score < least) {
          least = score;
          edge.points = route;
          changed = true;
        }
        if (least === 0) {
          break;
        }
      }
    }
    if (!changed) {
      return;
    }
  }
}
