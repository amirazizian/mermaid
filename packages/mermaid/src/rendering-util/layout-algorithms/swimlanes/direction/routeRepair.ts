/**
 * The last look at the routes before they are drawn: an edge that would make a reader take the
 * diagram for another one is routed afresh, and every other edge is left exactly as it is.
 *
 * An edge misleads when it runs behind a shape it has nothing to do with (and then seems to start
 * or end there), runs under its own end or on its border, stops short of a shape it belongs to, shares a track
 * with an edge it has no end in common with, or crosses one that it also runs close beside. The passes before this one each keep clear of some of
 * these and not of others, and a pass can bring back what an earlier one took out; this one looks
 * at what is left. A new route is taken only when less of the edge misleads.
 *
 * Like the rerouting of detours, this is done for edges with an end whose producer declared an
 * endpoint profile.
 */
import {
  commonGroupBox,
  crossingsOf,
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
  joinsANote,
  labelNodeIdOf,
  meetsAtVertices,
  obstaclesOf,
  outOfOwnBox,
} from './endpointClip.js';
import type { RoutedEdge } from './endpointClip.js';
import { dedupeConsecutivePoints, rectOfNodeBounds } from './geometry.js';
import type { Point, RectBounds } from './geometry.js';
import { foreignParticipantBoxes } from './participantLinks.js';
import {
  bendsOf,
  crossesAlongATrack,
  lengthOf,
  segmentEntersRect,
  segmentHugsRect,
  sharedLength,
} from './vertexPorts.js';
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
/** Two lines that cross are followed into each other when they also run this close, for this long. */
const BESIDE = 9;
const TANGLE = 20;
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
/**
 * A track shared with a note's line counts, and costs, this share of one shared with a flow: the
 * line is as a rule drawn afresh, off the flows, once they are final.
 */
const PROVISIONAL_TRACK = 0.5;
/** What running along the edge's own source or target costs, per pixel. */
const OWN_HUG_COST = 40;
/** How far a port is to be from the shape at the edge's other end. */
const ENDS_APART = 10;
/** How far from a participant's corner a message may meet its border. */
const BAND_CORNER = 12;

/** How far past the room kept for a caption a message runs, and how far off the title of the pool it enters. */
const PAST_CAPTION = 4;
const BELOW_TITLE = 10;
/** How much longer a message may get to save a crossing. */
const LONGER_WAY = 120;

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
  /** Those of `shapes` that are other participants, which a message is kept out of. */
  foreign?: RectBounds[];
  /**
   * The routes of the other edges, whether they have an end in common with this one, and whether
   * they are a note's line, which is as a rule drawn afresh once the flows are final.
   */
  others: { points: Point[]; related: boolean; provisional?: boolean }[];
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

/** Whether two level or upright segments meet, at a corner or an end too. */
function meet(a1: Point, b1: Point, a2: Point, b2: Point): boolean {
  const overlaps = (axis: 'x' | 'y') =>
    Math.max(Math.min(a1[axis], b1[axis]), Math.min(a2[axis], b2[axis])) <=
    Math.min(Math.max(a1[axis], b1[axis]), Math.max(a2[axis], b2[axis]));
  return overlaps('x') && overlaps('y');
}

/**
 * How much of a route misleads. A line behind a shape or short of one counts twice as much as a
 * short track shared with another edge, and a longer shared track counts more.
 */
export function misleadingScore(route: Point[], { ends, shapes, others }: Situation): number {
  // A line that meets a diamond on a slanted side runs inside the diamond's box to the outline:
  // that stretch is the line's own end, not a run under its shape.
  const points = outOfOwnBox(outOfOwnBox(route, ends[0], true), ends[1], false);
  let score = 0;
  const enters = (rect: RectBounds) =>
    points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, rect, TOUCH));
  score += WRONG_SHAPE * shapes.filter(enters).length;
  // Right beside the border of another shape, a line reads as part of it.
  score += shapes.filter((rect) =>
    points.some((p, i) => i > 0 && segmentHugsRect(points[i - 1], p, rect, BESIDE_BORDER))
  ).length;
  for (const [i, end] of ends.entries()) {
    const tip = i === 0 ? route[0] : route[route.length - 1];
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
    const weight = other.provisional ? PROVISIONAL_TRACK : 1;
    let shared = 0;
    let beside = 0;
    let meets = false;
    for (let i = 1; i < points.length; i++) {
      for (let j = 1; j < other.points.length; j++) {
        const pair = [points[i - 1], points[i], other.points[j - 1], other.points[j]] as const;
        shared += sharedLength(...pair, ONE_TRACK);
        beside += sharedLength(...pair, BESIDE);
        meets ||= meet(...pair);
      }
    }
    if (shared > SHARED_SLACK) {
      score += weight * (1 + Math.min(1, shared / LONG_TRACK));
    } else if ((meets && beside > TANGLE) || crossesAlongATrack(points, other.points)) {
      // Also where the two cross along a stretch they share, too short to count as a track.
      score += weight * (1 + Math.min(1, beside / LONG_TRACK) / 2);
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
  holder: RectBounds | undefined,
  more: { xs: number[]; ys: number[] } = { xs: [], ys: [] }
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
    ...segmentsOf(others.filter((o) => !o.related && !o.provisional).map((o) => o.points)).map(
      (segment) => ({
        ...segment,
        weight: UNRELATED_TRACK,
      })
    ),
    ...segmentsOf(others.filter((o) => !o.related && o.provisional).map((o) => o.points)).map(
      (segment) => ({
        ...segment,
        weight: UNRELATED_TRACK * PROVISIONAL_TRACK,
      })
    ),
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
    xs: [...more.xs, ...tracks.filter((t) => !t.horizontal).flatMap((t) => beside(t.a.x))],
    ys: [...more.ys, ...tracks.filter((t) => t.horizontal).flatMap((t) => beside(t.a.y))],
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

/** What a caption written above its shape would take up: by now it is kept room for below it. */
function captionAbove({ shape, text }: Obstacle): RectBounds | undefined {
  return shape && text && text.top >= shape.bottom
    ? { ...text, top: shape.top - (text.bottom - text.top), bottom: shape.top }
    : undefined;
}

/**
 * Takes a message between a participant and a node past the flows it crosses, where a track beside
 * the captions of the nodes on its way does that without a longer way round. The straight run and
 * the detour it is first drawn with keep clear of shapes only.
 */
function uncrossParticipantLinks(
  links: Repairable[],
  obstacles: Obstacle[],
  situationOf: (link: Repairable) => Situation,
  nodeByIdMap: Map<string, any>,
  direction: string | undefined
): void {
  const isLevelFlow = direction === 'LR' || direction === 'RL';
  const captions = obstacles.flatMap((o) => captionAbove(o) ?? []);
  for (const link of links) {
    const { edge, ends } = link;
    if (ends[0].isBand === ends[1].isBand) {
      continue;
    }
    const situation = situationOf(link);
    const others = situation.others.map((o) => o.points);
    const old = dedupeConsecutivePoints(edge.points!, 1e-3);
    const crossings = crossingsOf(old, others);
    if (old.length < 2 || crossings === 0) {
      continue;
    }
    // The title bands of the pool and the lanes the node is in are no place for a line.
    const body = {
      left: Number.NEGATIVE_INFINITY,
      right: Number.POSITIVE_INFINITY,
      top: Number.NEGATIVE_INFINITY,
      bottom: Number.POSITIVE_INFINITY,
    };
    const start = isLevelFlow ? 'left' : 'top';
    for (
      let holder = nodeByIdMap.get(ends.find((end) => !end.isBand)!.node.parentId);
      holder;
      holder = nodeByIdMap.get(holder.parentId)
    ) {
      const title = holder.groupTitleRect as RectBounds | undefined;
      if (title) {
        body[start] = Math.max(body[start], isLevelFlow ? title.right : title.bottom);
      }
    }
    const texts = [...situation.texts, ...captions];
    const levels = texts.flatMap((r) => [r.top - PAST_CAPTION, r.bottom + PAST_CAPTION]);
    const route = routeAfresh(
      old,
      { ...situation, texts },
      TRIES[1],
      { ...body, [start]: body[start] + BELOW_TITLE - TRIES[1].inset },
      { xs: [], ys: levels }
    );
    const hits = (points: Point[]) =>
      texts.filter((r) =>
        points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, r, TOUCH))
      ).length;
    if (
      route &&
      route.length >= 2 &&
      crossingsOf(route, others) < crossings &&
      bendsOf(route) <= Math.max(bendsOf(old), 2) &&
      lengthOf(route) <= lengthOf(old) + LONGER_WAY &&
      hits(route) <= hits(old) &&
      misleadingScore(route, situation) <= misleadingScore(old, situation)
    ) {
      edge.points = route;
    }
  }
}

interface Repairable {
  edge: RoutedEdge;
  ends: [End, End];
}

/**
 * Routes the edges that mislead afresh, where that takes away some of what misleads, after taking
 * the messages of participants past flows they need not cross.
 */
export function repairMisleadingRoutes(
  edges: unknown[],
  nodeByIdMap: Map<string, any>,
  direction?: string
): void {
  const routed = (edges as RoutedEdge[]).filter(
    (e) => !e.isLayoutOnly && e.points && e.points.length >= 2
  );
  const endOf = (id: string | undefined): End | undefined => {
    const node = id ? nodeByIdMap.get(id) : undefined;
    const isBand = Boolean(node?.isGroup);
    const rect = node && (isBand ? rectOfNodeBounds(node) : endpointRectOf(node));
    return id && rect ? { id, node, rect, isBand } : undefined;
  };
  const repairable: Repairable[] = routed.flatMap((edge) => {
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
  const situationOf = ({ edge, ends }: Repairable): Situation => {
    const exempt = new Set([ends[0].id, ends[1].id, labelNodeIdOf(edge)]);
    const inTheWay = obstacles.filter((o) => !exempt.has(o.id));
    const foreign = ends.some((end) => end.isBand)
      ? foreignParticipantBoxes(nodes, edge.start, edge.end)
      : [];
    return {
      ends,
      shapes: [...inTheWay.flatMap((o) => (o.shape ? [o.shape] : [])), ...foreign],
      foreign,
      texts: inTheWay.flatMap((o) => (o.text ? [o.text] : [])),
      others: routed
        .filter((e) => e !== edge)
        .map((e) => ({
          points: dedupeConsecutivePoints(e.points!, 1e-3),
          related: e.start === edge.start || e.end === edge.end,
          provisional: joinsANote(e, nodeByIdMap),
        })),
    };
  };
  uncrossParticipantLinks(repairable, obstacles, situationOf, nodeByIdMap, direction);
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    let changed = false;
    for (const { edge, ends } of repairable) {
      const hasBand = ends.some((end) => end.isBand);
      const situation = situationOf({ edge, ends });
      const old = dedupeConsecutivePoints(edge.points!, 1e-3);
      let least = old.length < 2 ? Number.POSITIVE_INFINITY : misleadingScore(old, situation);
      if (least === 0) {
        continue;
      }
      const holder = hasBand ? undefined : commonGroupBox(ends[0].node, ends[1].node, nodeByIdMap);
      // A message between participants that are not neighbours passes the ones between them, and
      // finds no way while they are kept shut: then it may pass those it passes already, so that
      // it can at least leave a track it shares with another message.
      const passed = (situation.foreign ?? []).filter((box) =>
        old.some((p, i) => i > 0 && segmentEntersRect(old[i - 1], p, box, TOUCH))
      );
      const open = { ...situation, shapes: situation.shapes.filter((r) => !passed.includes(r)) };
      for (const around of passed.length ? [situation, open] : [situation]) {
        for (const attempt of TRIES) {
          const route = routeAfresh(old, around, attempt, holder);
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
        // Passing those participants is all that is left to count: nothing to gain by opening them.
        if (least <= WRONG_SHAPE * passed.length) {
          break;
        }
      }
    }
    if (!changed) {
      return;
    }
  }
}
