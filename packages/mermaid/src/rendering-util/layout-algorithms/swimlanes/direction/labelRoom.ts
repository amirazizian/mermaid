/**
 * Gives the labels of the flows between participants room of their own: the gap between two
 * participants grows to hold them, and each label gets a place in it at its line.
 *
 * A flow label is first set where its line happens to leave room. A message from a task to another
 * participant runs straight out of a crowded lane, where there is none, and its label stays on the
 * task. The gap between the participants holds nothing but such lines, so room made there is free.
 */
import type { LayoutData, Node } from '../../../types.js';
import { openRoom } from '../makeRoom.js';
import {
  inflateRect,
  rectOfNodeBounds,
  rectsOverlap,
  segmentBoundsOverlapRect,
} from './geometry.js';
import { isParticipant } from './separateParticipants.js';
import { captionBoxOf } from '../captionsLast.js';

/** Room between a label and its line, a neighbouring label, and the participants. */
const PAD = 6;
/** A label this near its line is at it. */
const AT_LINE = 8;
/** What a line of another flow behind a label costs, against a level more or a place beside. */
const BEHIND_COST = 100;
/** A label that reaches past the participants makes the diagram wider. */
const OUTSIDE_COST = 50;
const LEVEL_COST = 10;
const BESIDE_COST = 1;

interface Point {
  x: number;
  y: number;
}

interface Wanted {
  label: Node;
  /** Where the flow crosses the gap, across it. */
  at: number;
}

interface Placed {
  level: number;
  from: number;
  to: number;
}

/**
 * Sets each label at a level of the gap, on its line or right beside it, so that no label lies on
 * another and as few lines as can be pass behind one. Returns the places in the order of `wanted`.
 */
export function levelsFor(
  wanted: { at: number; wide: number }[],
  crossings: number[],
  [low, high]: [number, number]
): Placed[] {
  const placed: Placed[] = [];
  const order = wanted.map((_, i) => i).sort((a, b) => wanted[a].at - wanted[b].at);
  for (const i of order) {
    const { at, wide } = wanted[i];
    const ranges = [
      { from: at - wide / 2, cost: 0 },
      { from: at - PAD - wide, cost: BESIDE_COST },
      { from: at + PAD, cost: BESIDE_COST },
    ];
    let best: (Placed & { cost: number }) | undefined;
    const levels = Math.max(-1, ...placed.filter(Boolean).map((p) => p.level)) + 1;
    for (let level = 0; level <= levels; level++) {
      for (const { from, cost: beside } of ranges) {
        const to = from + wide;
        const taken = placed.some(
          (p) => p?.level === level && from < p.to + PAD && to > p.from - PAD
        );
        if (taken) {
          continue;
        }
        const behind = crossings.filter(
          (x) => Math.abs(x - at) > 0.5 && x > from - 2 && x < to + 2
        ).length;
        const outside = from < low || to > high ? OUTSIDE_COST : 0;
        const cost = BEHIND_COST * behind + LEVEL_COST * level + beside + outside;
        if (!best || cost < best.cost) {
          best = { level, from, to, cost };
        }
      }
    }
    placed[i] = { level: best!.level, from: best!.from, to: best!.to };
  }
  return placed;
}

/** Whether a label is at its own line and lies on no shape, text or line of another flow. */
function isWellPlaced(label: Node, own: Point[], nodes: Node[], routes: Map<string, Point[]>) {
  const box = rectOfNodeBounds(label);
  if (!box) {
    return false;
  }
  const touches = (points: Point[], room: number) =>
    points.some(
      (p, i) => i > 0 && segmentBoundsOverlapRect(points[i - 1], p, inflateRect(box, room))
    );
  return (
    touches(own, AT_LINE) &&
    ![...routes.values()].some((points) => points !== own && touches(points, 0)) &&
    !nodes.some((node) => {
      if (node === label || node.isGroup) {
        return false;
      }
      const other = rectOfNodeBounds(node);
      const caption = node.metadata?.captionAt ? captionBoxOf(node) : undefined;
      return [other, caption].some((rect) => rect !== undefined && rectsOverlap(box, rect));
    })
  );
}

/**
 * Places the labels of flows that cross the gap between two participants in that gap, which is
 * made as large as they need. A label that is well placed where it is stays there. Returns the
 * ids of the label nodes it placed.
 */
export function placeLabelsBetweenParticipants(
  layout: LayoutData,
  direction?: string
): Set<string> {
  const settled = new Set<string>();
  const nodes = layout.nodes ?? [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  // The axis the participants are stacked along, and the one a label lies across the gap.
  const axis: 'x' | 'y' = direction === 'LR' || direction === 'RL' ? 'y' : 'x';
  const across = axis === 'y' ? 'x' : 'y';
  const [size, span] =
    axis === 'y' ? (['height', 'width'] as const) : (['width', 'height'] as const);
  const startOf = (node: Node) => node[axis]! - node[size]! / 2;
  const endOf = (node: Node) => node[axis]! + node[size]! / 2;
  const routes = new Map<string, Point[]>();
  for (const edge of layout.edges ?? []) {
    if (!edge.isLayoutOnly && edge.points) {
      routes.set(edge.id, edge.points as Point[]);
    }
  }
  const participants = nodes
    .filter(
      (node) =>
        isParticipant(node) && [node.x, node.y, node.width, node.height].every(Number.isFinite)
    )
    .sort((a, b) => startOf(a) - startOf(b));

  for (let i = 0; i + 1 < participants.length; i++) {
    const [before, after] = [participants[i], participants[i + 1]];
    const gap: [number, number] = [endOf(before), startOf(after)];
    if (gap[1] - gap[0] < 1) {
      continue;
    }
    const wanted: Wanted[] = [];
    const crossings: number[] = [];
    for (const edge of layout.edges ?? []) {
      const points = routes.get(edge.id);
      if (!points) {
        continue;
      }
      const crossing = points.slice(1).flatMap((b, k) => {
        const a = points[k];
        const spans =
          Math.abs(a[across] - b[across]) < 0.5 &&
          Math.min(a[axis], b[axis]) <= gap[0] + 0.5 &&
          Math.max(a[axis], b[axis]) >= gap[1] - 0.5;
        return spans ? [a[across]] : [];
      });
      crossings.push(...crossing);
      const label = edge.labelNodeId ? byId.get(edge.labelNodeId) : undefined;
      if (
        crossing.length &&
        label &&
        label.width! > 0 &&
        label.height! > 0 &&
        !settled.has(label.id) &&
        !isWellPlaced(label, points, nodes, routes)
      ) {
        wanted.push({ label, at: crossing[0] });
        settled.add(label.id);
      }
    }
    if (!wanted.length) {
      continue;
    }
    const thick = Math.max(...wanted.map(({ label }) => label[size]!));
    const within: [number, number] = [
      Math.min(before[across]! - before[span]! / 2, after[across]! - after[span]! / 2),
      Math.max(before[across]! + before[span]! / 2, after[across]! + after[span]! / 2),
    ];
    const places = levelsFor(
      wanted.map(({ label, at }) => ({ at, wide: label[span]! })),
      crossings,
      within
    );
    const levels = Math.max(...places.map((p) => p.level)) + 1;
    const needed = levels * (thick + PAD) + PAD;
    if (needed > gap[1] - gap[0]) {
      openRoom(layout, axis, (gap[0] + gap[1]) / 2, needed - (gap[1] - gap[0]));
    }
    for (const [k, { label }] of wanted.entries()) {
      label[axis] = gap[0] + PAD + places[k].level * (thick + PAD) + thick / 2;
      label[across] = (places[k].from + places[k].to) / 2;
      // It lies in no lane now.
      delete label.parentId;
    }
  }
  return settled;
}
