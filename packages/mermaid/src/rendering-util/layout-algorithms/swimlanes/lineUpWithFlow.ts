/**
 * Lines the nodes of neighbouring ranks up along the flow: a step stands straight under the one it
 * follows, and under a fork the way that goes on the longest does, with the others beside it.
 *
 * Rows that are each centred in their lane put a target off to the side of its source for no
 * reason but the width of its neighbours, and the edges then have to bend round each other. The
 * order within each rank is kept. A row may come out wider than it was: the caller makes the lane
 * hold it.
 */
import type { NodeId } from './helpers.js';

export interface LineUpInput {
  layers: NodeId[][];
  edges: { src: NodeId; dst: NodeId }[];
  /** Where each node stands across the flow. */
  x: Record<NodeId, number>;
  laneOf: (id: NodeId) => string | null;
  /** The least distance between the centres of two nodes that stand beside each other. */
  apart: (before: NodeId, after: NodeId) => number;
}

type LaneRow = Map<string | null, NodeId[]>;

/** The number of steps on the longest way from each node along `next`. */
function reachAlong(layers: NodeId[][], next: Map<NodeId, NodeId[]>): Map<NodeId, number> {
  const reach = new Map<NodeId, number>();
  for (const layer of layers) {
    for (const id of layer) {
      reach.set(id, Math.max(0, ...(next.get(id) ?? []).map((to) => (reach.get(to) ?? 0) + 1)));
    }
  }
  return reach;
}

function neighbours(pairs: [NodeId, NodeId][]): Map<NodeId, NodeId[]> {
  const result = new Map<NodeId, NodeId[]>();
  for (const [from, to] of pairs) {
    const list = result.get(from);
    if (list) {
      list.push(to);
    } else {
      result.set(from, [to]);
    }
  }
  return result;
}

/** Where every node would stand, or nothing when the order of the rows contradicts itself. */
export function lineUpWithFlow(input: LineUpInput): Record<NodeId, number> | undefined {
  const { layers, edges, x, laneOf, apart } = input;
  const rankOf = new Map<NodeId, number>();
  const placeOf = new Map<NodeId, number>();
  const rows: LaneRow[] = layers.map((layer, rank) => {
    const row: LaneRow = new Map();
    for (const id of [...layer].sort((a, b) => x[a] - x[b])) {
      const lane = laneOf(id);
      const list = row.get(lane) ?? [];
      rankOf.set(id, rank);
      placeOf.set(id, list.length);
      list.push(id);
      row.set(lane, list);
    }
    return row;
  });

  const ranked = edges.filter(({ src, dst }) => rankOf.has(src) && rankOf.has(dst));
  const below = reachAlong(
    [...layers].reverse(),
    neighbours(ranked.map(({ src, dst }) => [src, dst]))
  );
  const above = reachAlong(layers, neighbours(ranked.map(({ src, dst }) => [dst, src])));

  // Each node is paired with one node at most in the rank before its own and one in the rank after.
  // The longest ways choose first, and no pair may cross one chosen before it.
  const candidates = ranked
    .filter(
      ({ src, dst }) => rankOf.get(dst) === rankOf.get(src)! + 1 && laneOf(src) === laneOf(dst)
    )
    .map((edge, i) => ({ ...edge, i, way: above.get(edge.src)! + below.get(edge.dst)! }))
    .sort((a, b) => b.way - a.way || a.i - b.i);
  const nextOf = new Map<NodeId, NodeId>();
  const previousOf = new Map<NodeId, NodeId>();
  for (const { src, dst } of candidates) {
    if (nextOf.has(src) || previousOf.has(dst)) {
      continue;
    }
    const row = rows[rankOf.get(src)!].get(laneOf(src))!;
    const crosses = row.some((other) => {
      const to = nextOf.get(other);
      return (
        to !== undefined &&
        (placeOf.get(other)! - placeOf.get(src)!) * (placeOf.get(to)! - placeOf.get(dst)!) < 0
      );
    });
    if (!crosses) {
      nextOf.set(src, dst);
      previousOf.set(dst, src);
    }
  }

  // The nodes that stand on one line, under the first of them.
  const lineOf = new Map<NodeId, NodeId>();
  const members = new Map<NodeId, NodeId[]>();
  for (const id of layers.flat()) {
    const line = lineOf.get(previousOf.get(id) ?? '') ?? id;
    lineOf.set(id, line);
    members.set(line, [...(members.get(line) ?? []), id]);
  }
  const wanted = new Map<NodeId, number>();
  for (const [line, ids] of members) {
    wanted.set(line, ids.reduce((sum, id) => sum + x[id], 0) / ids.length);
  }

  const after = new Map<NodeId, { to: NodeId; distance: number }[]>();
  const waitsFor = new Map<NodeId, number>();
  for (const row of rows.flatMap((r) => [...r.values()])) {
    for (let i = 1; i < row.length; i++) {
      const from = lineOf.get(row[i - 1])!;
      const to = lineOf.get(row[i])!;
      after.set(from, [...(after.get(from) ?? []), { to, distance: apart(row[i - 1], row[i]) }]);
      waitsFor.set(to, (waitsFor.get(to) ?? 0) + 1);
    }
  }
  const order = [...members.keys()].filter((line) => !waitsFor.get(line));
  for (const line of order) {
    for (const { to } of after.get(line) ?? []) {
      const left = waitsFor.get(to)! - 1;
      waitsFor.set(to, left);
      if (left === 0) {
        order.push(to);
      }
    }
  }
  if (order.length < members.size) {
    return undefined;
  }

  // Making room by moving only to the one side, then only to the other. Both keep the distances,
  // so halfway between them does too, and leaves the row about where it was.
  const onward = new Map(wanted);
  for (const line of order) {
    for (const { to, distance } of after.get(line) ?? []) {
      onward.set(to, Math.max(onward.get(to)!, onward.get(line)! + distance));
    }
  }
  const back = new Map(wanted);
  for (const line of [...order].reverse()) {
    for (const { to, distance } of after.get(line) ?? []) {
      back.set(line, Math.min(back.get(line)!, back.get(to)! - distance));
    }
  }
  const placed: Record<NodeId, number> = Object.create(null);
  for (const [id, line] of lineOf) {
    placed[id] = (onward.get(line)! + back.get(line)!) / 2;
  }
  return placed;
}
