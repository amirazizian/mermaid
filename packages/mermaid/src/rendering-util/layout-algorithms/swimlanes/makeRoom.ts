/**
 * Making room in a finished layout. Every route runs level or upright, so a strip of empty space
 * can be put in along a straight line: all that lies past the line moves on, and the routes, lanes
 * and pools that cross it grow longer. Nothing comes to lie on anything it did not lie on before,
 * and no route needs to be found again.
 */
import type { LayoutData, Node } from '../../types.js';

const isMeasured = (node: Node): boolean =>
  [node.x, node.y, node.width, node.height].every(
    (value) => typeof value === 'number' && Number.isFinite(value)
  );

/**
 * Opens `by` pixels of room at `cut` along an axis: all that lies past it moves on, and a lane or
 * a pool that spans it grows. Routes keep their right angles, as every point is moved alike.
 */
export function openRoom(layout: LayoutData, axis: 'x' | 'y', cut: number, by: number): void {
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

/**
 * The line nearest to `from`, going `towards` -1 or 1 and no further than `limit`, that no node
 * lies across: a strip put in there takes no shape apart. Nothing when there is none.
 */
export function freeCut(
  nodes: Node[],
  axis: 'x' | 'y',
  from: number,
  towards: -1 | 1,
  limit: number
): number | undefined {
  const size = axis === 'x' ? 'width' : 'height';
  const spans = nodes
    .filter((node) => !node.isGroup && isMeasured(node))
    .map((node) => [node[axis]! - node[size]! / 2, node[axis]! + node[size]! / 2]);
  let cut = from;
  for (let moved = true; moved; ) {
    moved = false;
    for (const [start, end] of spans) {
      if (cut > start - 0.5 && cut < end + 0.5) {
        cut = towards > 0 ? end + 1 : start - 1;
        moved = true;
      }
    }
    if (towards > 0 ? cut > limit : cut < limit) {
      return undefined;
    }
  }
  return cut;
}
