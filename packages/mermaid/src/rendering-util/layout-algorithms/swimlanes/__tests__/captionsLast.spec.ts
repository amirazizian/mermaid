import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { captionBoxOf, captionCandidates, placeCaptionsLast } from '../captionsLast.js';

interface Point {
  x: number;
  y: number;
}

/** A 36 px event with a 60 x 16 caption written 6 px under it, in a box that keeps room for it. */
const event = (id: string, x: number, y: number, extra: Record<string, unknown> = {}): Node =>
  ({
    id,
    x,
    y,
    width: 60,
    height: 80,
    parentId: 'lane',
    isGroup: false,
    shape: 'bpmn-start',
    metadata: {
      endpointProfile: 'vertex',
      drawnExtent: { width: 36, height: 36 },
      caption: { width: 60, height: 16, y: 32 },
      ...extra,
    },
  }) as unknown as Node;

const task = (id: string, x: number, y: number): Node =>
  ({
    id,
    x,
    y,
    width: 100,
    height: 60,
    parentId: 'lane',
    isGroup: false,
    metadata: { endpointProfile: 'flat' },
  }) as unknown as Node;

const lane = (x: number, y: number, width: number, height: number): Node =>
  ({
    id: 'lane',
    x,
    y,
    width,
    height,
    isGroup: true,
    metadata: { laneRole: 'lane' },
  }) as unknown as Node;

const edge = (id: string, points: Point[]) => ({ id, start: 'a', end: 'b', points });

const run = (nodes: Node[], edges: ReturnType<typeof edge>[], room = true) => {
  const layout = { nodes, edges, config: {} } as unknown as LayoutData;
  const unplaced = placeCaptionsLast(layout, new Map(nodes.map((n) => [n.id, n])), { room });
  return { layout, unplaced };
};

const middleOf = (node: Node) => {
  const box = captionBoxOf(node)!;
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
};

describe('placeCaptionsLast', () => {
  it('leaves a caption no line touches under its shape', () => {
    const start = event('start', 0, 0);
    const { unplaced } = run(
      [lane(0, 0, 600, 400), start],
      [
        edge('out', [
          { x: 18, y: 0 },
          { x: 200, y: 0 },
        ]),
      ]
    );
    expect(unplaced.size).toBe(0);
    expect(start.metadata?.captionAt).toEqual({ x: 0, y: 32, place: 'below' });
  });

  it('moves a caption above its shape when a line leaves the shape downwards through it', () => {
    const start = event('start', 0, 0);
    run(
      [lane(0, 0, 600, 400), start],
      [
        edge('down', [
          { x: 0, y: 18 },
          { x: 0, y: 180 },
        ]),
      ]
    );
    expect(start.metadata?.captionAt).toMatchObject({ place: 'above' });
    expect(middleOf(start).y).toBe(-32);
  });

  it('keeps off the side its notes are drawn on where another side is free', () => {
    const start = event('start', 0, 0);
    const note = {
      ...task('note', 0, -100),
      metadata: { anchorTo: { hostId: 'start', gap: 18 }, attachFace: 'right' },
    } as unknown as Node;
    run(
      [lane(0, 0, 600, 600), start, note],
      [
        edge('down', [
          { x: 0, y: 18 },
          { x: 0, y: 180 },
        ]),
      ]
    );
    expect(start.metadata?.captionAt).not.toMatchObject({ place: 'above' });
  });

  it('makes room beside its shape where no place round it is free, and moves what is past it', () => {
    // A line leaves the event downwards, others pass just over and under it, and tasks stand
    // close on either side: no place round the event is free until a strip opens beside it.
    const start = event('start', 0, 0);
    const left = task('left', -100, 0);
    const right = task('right', 100, 0);
    const edges = [
      edge('down', [
        { x: 0, y: 18 },
        { x: 0, y: 300 },
      ]),
      edge('under', [
        { x: -300, y: 40 },
        { x: 300, y: 40 },
      ]),
      edge('over', [
        { x: -300, y: -30 },
        { x: 300, y: -30 },
      ]),
    ];
    const { unplaced } = run([lane(0, 0, 800, 600), start, left, right], edges);
    expect(unplaced.size).toBe(0);
    expect(start.metadata?.captionAt).toMatchObject({ place: 'right' });
    // The task past the strip moved on; the event and the task before it stayed.
    expect(right.x).toBeGreaterThan(100);
    expect([start.x, left.x]).toEqual([0, -100]);
    expect(edges[1].points[1].x).toBeGreaterThan(300);
  });

  it('takes the room out again when it does not help', () => {
    const start = event('start', 0, 0);
    const edges = [
      edge('down', [
        { x: 0, y: 18 },
        { x: 0, y: 300 },
      ]),
      edge('up', [
        { x: 0, y: -18 },
        { x: 0, y: -300 },
      ]),
      edge('right', [
        { x: 18, y: 0 },
        { x: 300, y: 0 },
      ]),
      edge('left', [
        { x: -18, y: 0 },
        { x: -300, y: 0 },
      ]),
      // A frame of lines round the event, too close for any place.
      edge('box', [
        { x: -40, y: -40 },
        { x: 40, y: -40 },
        { x: 40, y: 40 },
        { x: -40, y: 40 },
        { x: -40, y: -40 },
      ]),
    ];
    const before = JSON.stringify(edges);
    const { unplaced } = run([lane(0, 0, 600, 600), start], edges);
    expect(unplaced.has('start')).toBe(true);
    expect(JSON.stringify(edges)).toBe(before);
    expect(start.metadata?.captionAt).toBeUndefined();
  });

  it('leaves nodes that write no caption outside their shape as they are', () => {
    const plain = task('plain', 0, 0);
    const { unplaced } = run([plain], []);
    expect(unplaced.size).toBe(0);
    expect(plain.metadata).toEqual({ endpointProfile: 'flat' });
  });
});

describe('captionCandidates', () => {
  it('tries under the shape first, then above, then beside', () => {
    const shape = { left: -18, right: 18, top: -18, bottom: 18 };
    const places = captionCandidates(shape, 60, 16);
    expect([places[0].place, places[0].x, places[0].y]).toEqual(['below', 0, 32]);
    const first = (place: string) => places.findIndex((c) => c.place === place);
    expect(first('above')).toBeLessThan(first('right'));
    expect(first('right')).toBeLessThan(first('left'));
  });
});
