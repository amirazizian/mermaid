import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { freeCut, openRoom } from '../makeRoom.js';

const box = (id: string, x: number, y: number, width = 100, height = 80, extra = {}) =>
  ({ id, x, y, width, height, ...extra }) as unknown as Node;

describe('openRoom', () => {
  const layout = () =>
    ({
      nodes: [
        box('lane', 200, 100, 400, 200, { isGroup: true }),
        box('a', 100, 100),
        box('b', 300, 100),
      ],
      edges: [
        {
          id: 'e',
          start: 'a',
          end: 'b',
          points: [
            { x: 150, y: 100 },
            { x: 250, y: 100 },
          ],
        },
      ],
    }) as unknown as LayoutData;

  it('moves what lies past the cut and lets what crosses it grow', () => {
    const data = layout();
    openRoom(data, 'x', 200, 60);
    const [lane, a, b] = data.nodes;
    expect([a.x, b.x]).toEqual([100, 360]);
    expect([lane.x, lane.width]).toEqual([230, 460]);
    expect(data.edges[0].points).toEqual([
      { x: 150, y: 100 },
      { x: 310, y: 100 },
    ]);
  });

  it('leaves the other axis alone', () => {
    const data = layout();
    openRoom(data, 'y', -10, 50);
    expect(data.nodes.map((n) => n.x)).toEqual([200, 100, 300]);
    expect(data.nodes.map((n) => n.y)).toEqual([150, 150, 150]);
  });
});

describe('freeCut', () => {
  const nodes = [box('a', 100, 100), box('b', 300, 130), box('lane', 200, 100, 400, 400)];
  nodes[2].isGroup = true;

  it('goes past every shape that lies across the line', () => {
    // a ends at 140, b at 170.
    expect(freeCut(nodes, 'y', 141, 1, 400)).toBe(171);
    expect(freeCut(nodes, 'y', 59, -1, -400)).toBe(59);
  });

  it('finds none within the limit', () => {
    expect(freeCut(nodes, 'y', 100, 1, 160)).toBeUndefined();
  });
});
