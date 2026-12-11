import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { levelsFor, placeLabelsBetweenParticipants } from '../direction/labelRoom.js';

describe('levelsFor', () => {
  it('sets a label on its line where no other line runs', () => {
    expect(levelsFor([{ at: 500, wide: 200 }], [500], [0, 1000])).toEqual([
      { level: 0, from: 400, to: 600 },
    ]);
  });

  it('sets the labels of two lines side by side to either side of them', () => {
    const places = levelsFor(
      [
        { at: 500, wide: 200 },
        { at: 518, wide: 200 },
      ],
      [500, 518],
      [0, 1000]
    );
    expect(places.map((p) => p.level)).toEqual([0, 0]);
    expect(places[0].to).toBeLessThan(500);
    expect(places[1].from).toBeGreaterThan(518);
  });

  it('gives labels that would lie on each other a level each', () => {
    const places = levelsFor(
      [
        { at: 300, wide: 400 },
        { at: 500, wide: 400 },
        { at: 700, wide: 400 },
      ],
      [300, 500, 700],
      [0, 1000]
    );
    expect(new Set(places.map((p) => p.level)).size).toBeGreaterThan(1);
    for (const [i, p] of places.entries()) {
      for (const q of places.slice(i + 1)) {
        expect(p.level !== q.level || p.to <= q.from || q.to <= p.from).toBe(true);
      }
    }
  });
});

describe('placeLabelsBetweenParticipants', () => {
  const pool = (id: string, y: number, height: number) =>
    ({
      id,
      isGroup: true,
      x: 300,
      y,
      width: 600,
      height,
      metadata: { laneRole: 'pool' },
    }) as unknown as Node;
  const layout = (labelAt: { x: number; y: number }) =>
    ({
      nodes: [
        pool('shop', 100, 200),
        pool('buyer', 286, 100),
        { id: 'task', x: 300, y: 100, width: 100, height: 80, parentId: 'shop' },
        { id: 'label', isEdgeLabel: true, ...labelAt, width: 200, height: 40, parentId: 'shop' },
      ],
      edges: [
        {
          id: 'message',
          start: 'task',
          end: 'buyer',
          labelNodeId: 'label',
          points: [
            { x: 300, y: 140 },
            { x: 300, y: 236 },
          ],
        },
      ],
    }) as unknown as LayoutData;

  it('makes the gap hold a label that lies on its task', () => {
    const data = layout({ x: 300, y: 100 });
    expect(placeLabelsBetweenParticipants(data, 'LR')).toEqual(new Set(['label']));
    const [shop, buyer, , label] = data.nodes;
    const [top, bottom] = [shop.y! + shop.height! / 2, buyer.y! - buyer.height! / 2];
    expect(bottom - top).toBeGreaterThanOrEqual(40 + 12);
    expect(label.y! - 20).toBeGreaterThanOrEqual(top);
    expect(label.y! + 20).toBeLessThanOrEqual(bottom);
    expect(label.x).toBe(300);
    // The message still ends on the other participant.
    expect(data.edges[0].points!.at(-1)).toEqual({ x: 300, y: bottom });
  });

  it('leaves a label alone that is on its line and on nothing else', () => {
    const data = layout({ x: 300, y: 170 });
    expect(placeLabelsBetweenParticipants(data, 'LR').size).toBe(0);
    expect(data.nodes[1].y).toBe(286);
  });
});
