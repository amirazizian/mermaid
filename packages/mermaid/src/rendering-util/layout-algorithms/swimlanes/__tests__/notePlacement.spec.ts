import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { placeNotesLast } from '../notePlacement.js';

interface Point {
  x: number;
  y: number;
}

const shape = (id: string, x: number, y: number, extra: Partial<Node> = {}): Node =>
  ({
    id,
    x,
    y,
    width: 100,
    height: 80,
    parentId: 'lane',
    isGroup: false,
    metadata: { endpointProfile: 'flat' },
    ...extra,
  }) as Node;

const gateway = (id: string, x: number, y: number): Node =>
  shape(id, x, y, {
    width: 100,
    height: 110,
    shape: 'bpmn-gateway',
    metadata: { endpointProfile: 'vertex', drawnExtent: { width: 50, height: 50 } },
  } as Partial<Node>);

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

const note = (x: number, y: number, width: number, height: number, face = 'right'): Node =>
  shape('note', x, y, {
    width,
    height,
    metadata: { endpointProfile: 'flat', anchorTo: { hostId: 'host', gap: 18 }, attachFace: face },
  });

const edge = (start: string, end: string, points: Point[]) => ({
  id: `${start}-${end}`,
  start,
  end,
  points,
});

const run = (nodes: Node[], edges: ReturnType<typeof edge>[], room = false) => {
  const layout = { nodes, edges, config: {} } as unknown as LayoutData;
  placeNotesLast(layout, new Map(nodes.map((n) => [n.id, n])), 'LR', { room });
  return layout;
};

const copyOf = (layout: LayoutData) =>
  JSON.stringify({
    nodes: layout.nodes.map((n) => [n.id, n.x, n.y, n.width, n.height]),
    edges: layout.edges.map((e) => e.points),
  });

describe('placeNotesLast', () => {
  it("draws a note's line as one straight stroke to a diamond's side, both ends pinned", () => {
    const host = gateway('host', 0, 0);
    const free = note(-150, -100, 120, 60);
    const line = edge('note', 'host', [
      { x: -90, y: -100 },
      { x: -40, y: -100 },
      { x: -40, y: 0 },
      { x: -25, y: 0 },
    ]);
    run([lane(0, 0, 900, 700), host, free], [line]);

    const [a, b, c, d] = line.points;
    expect(line.points).toHaveLength(4);
    expect(a).toEqual(b);
    expect(c).toEqual(d);
    // Leaves the bracket, turned to the gateway.
    expect(free.metadata?.attachFace).toBe('right');
    expect(a.x).toBeCloseTo(free.x! + free.width! / 2);
    // Ends on the diamond's outline, on a side and not at a vertex.
    const dx = Math.abs(d.x - host.x!);
    const dy = Math.abs(d.y - host.y!);
    expect(dx / 25 + dy / 25).toBeCloseTo(1, 3);
    expect(Math.min(dx, dy)).toBeGreaterThan(2);
  });

  it('leaves a note whose stroke from where it stands is clean where it is', () => {
    const host = shape('host', 0, 0);
    // Further from its task than it need be, but nothing is in the way of its line.
    const free = note(-220, 0, 120, 60);
    const line = edge('note', 'host', [
      { x: -160, y: 0 },
      { x: -50, y: 0 },
    ]);
    run([lane(0, 0, 900, 700), host, free], [line]);

    expect([free.x, free.y]).toEqual([-220, 0]);
    expect(line.points[0]).toEqual({ x: -160, y: 0 });
    expect(line.points.at(-1)).toEqual({ x: -50, y: 0 });
  });

  it('moves a note whose stroke would cross a flow to where it crosses none', () => {
    const host = shape('host', 0, 0);
    const free = note(-220, 0, 120, 60);
    const line = edge('note', 'host', [
      { x: -160, y: 0 },
      { x: -50, y: 0 },
    ]);
    const flow = edge('a', 'b', [
      { x: -100, y: -300 },
      { x: -100, y: 300 },
    ]);
    run([lane(0, 0, 900, 700), host, free], [line, flow]);

    expect([free.x, free.y]).not.toEqual([-220, 0]);
    const [from, to] = [line.points[0], line.points.at(-1)!];
    const crosses = Math.min(from.x, to.x) < -100 === Math.max(from.x, to.x) > -100;
    expect(crosses).toBe(false);
  });

  it('keeps the place and the line of a note that has no place to draw a clean stroke from', () => {
    // The lane holds the note only left of its task, and a wall stands between them.
    const host = shape('host', 0, 0);
    const wall = shape('wall', -100, 0, { width: 40, height: 400 });
    const stuck = note(-200, 0, 120, 60);
    const line = edge('note', 'host', [
      { x: -140, y: 0 },
      { x: -50, y: 0 },
    ]);
    const layout = run([lane(-100, 0, 500, 120), host, wall, stuck], [line]);

    expect([stuck.x, stuck.y]).toEqual([-200, 0]);
    expect(stuck.metadata?.attachFace).toBe('right');
    expect(layout.edges[0].points).toEqual([
      { x: -140, y: 0 },
      { x: -50, y: 0 },
    ]);
  });

  it('takes room out again when it does not give the note a clean place', () => {
    // Flows run up and down through the task, and the lane is too narrow for the note beside
    // them: room above or below the task is crossed by a flow too.
    const host = shape('host', 0, 0);
    const up = shape('up', 0, -150, { width: 60, height: 40 });
    const down = shape('down', 0, 150, { width: 60, height: 40 });
    const stuck = note(0, -90, 160, 40);
    const edges = [
      edge('up', 'host', [
        { x: 0, y: -130 },
        { x: 0, y: -40 },
      ]),
      edge('host', 'down', [
        { x: 0, y: 40 },
        { x: 0, y: 130 },
      ]),
      edge('note', 'host', [
        { x: 80, y: -90 },
        { x: 60, y: -90 },
        { x: 60, y: -20 },
        { x: 50, y: -20 },
      ]),
    ];
    const nodes = [lane(0, 0, 200, 400), host, up, down, stuck];
    const before = copyOf({ nodes, edges } as unknown as LayoutData);
    const layout = run(nodes, edges, true);

    expect(copyOf(layout)).toEqual(before);
  });
  it('gives no room to a note that stands clear of all, only nearer a shape than is tidy', () => {
    // The wall stands 2 px from the note: no place keeps the full room, but the note is clean
    // where it is, and room would only make the drawing larger.
    const host = shape('host', -150, 0);
    const wall = shape('wall', 60, 0, { width: 40 });
    const near = note(-22, 0, 120, 60, 'left');
    const line = edge('note', 'host', [
      { x: -82, y: 0 },
      { x: -92, y: 0 },
      { x: -92, y: 10 },
      { x: -100, y: 10 },
    ]);
    const nodes = [lane(-50, 0, 360, 100), host, wall, near];
    const before = JSON.stringify(nodes.map((n) => [n.id, n.x, n.y, n.width, n.height]));
    run(nodes, [line], true);

    expect(JSON.stringify(nodes.map((n) => [n.id, n.x, n.y, n.width, n.height]))).toEqual(before);
    // Its line is drawn afresh as one straight stroke.
    expect(line.points).toHaveLength(4);
    expect(line.points[0].y).toBeCloseTo(line.points.at(-1)!.y);
  });

  it('draws a stroke from a place nearer a shape than is tidy, rather than keep an old line', () => {
    const host = shape('host', -150, 0);
    const wall = shape('wall', 60, 0, { width: 40 });
    const near = note(-22, 0, 120, 60, 'left');
    const old = [
      { x: -82, y: 0 },
      { x: -92, y: 0 },
      { x: -92, y: 10 },
      { x: -100, y: 10 },
    ];
    const line = edge(
      'note',
      'host',
      old.map((p) => ({ ...p }))
    );
    run([lane(-50, 0, 360, 100), host, wall, near], [line]);

    expect(line.points).not.toEqual(old);
    const [from, to] = [line.points[0], line.points.at(-1)!];
    expect(from.x).toBeCloseTo(near.x! - 60);
    expect(to.x).toBeCloseTo(-100);
  });

  it('looks further from its element for a note that has no place near it', () => {
    // A label above the row takes every place within reach of the task: the note stands past it.
    const host = shape('host', 0, 0);
    const label = { id: 'label', x: 212, y: -29, width: 296, height: 18, isEdgeLabel: true };
    const far = note(480, 0, 120, 60, 'left');
    const old = [
      { x: 420, y: 0 },
      { x: 420, y: 30 },
      { x: 50, y: 30 },
    ];
    const line = edge(
      'note',
      'host',
      old.map((p) => ({ ...p }))
    );
    run([lane(300, 0, 800, 100), host, label as unknown as Node, far], [line]);

    expect(line.points).not.toEqual(old);
    expect(line.points).toHaveLength(4);
    expect(line.points[0].y).toBeCloseTo(line.points.at(-1)!.y);
    expect(line.points.at(-1)!.x).toBeCloseTo(50);
  });

  it('keeps the room made for one note for that note, not for the next', () => {
    // Two wide notes of a task at the start of a lane as high as the row, a wall beside it:
    // neither note has a place until room is made, and the room made for one holds one only.
    const host = shape('host', 0, 0);
    const wall = shape('wall', 110, 0, { width: 40 });
    const notes = ['a', 'b'].map((id) =>
      shape(id, 0, 0, {
        width: 380,
        height: 60,
        metadata: {
          endpointProfile: 'flat',
          anchorTo: { hostId: 'host', gap: 18 },
          attachFace: 'right',
        },
      })
    );
    const lines = notes.map((n) =>
      edge(n.id, 'host', [
        { x: 190, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 20 },
        { x: 50, y: 20 },
      ])
    );
    run([lane(150, 0, 800, 100), host, wall, ...notes], lines, true);

    // Each note has a stroke drawn afresh, its ends doubled, and the two stand apart.
    for (const line of lines) {
      expect(line.points).toHaveLength(4);
      expect(line.points[0]).toEqual(line.points[1]);
      expect(line.points[2]).toEqual(line.points[3]);
    }
    expect(Math.abs(notes[0].y! - notes[1].y!)).toBeGreaterThanOrEqual(60);
  });
  it('makes only as much room as a note needs beside the room that is there already', () => {
    // The lane has 40 px free above the task and the note needs some 80: a strip as high as the
    // whole note would leave half of itself empty.
    const host = shape('host', 0, 0);
    const wall = shape('wall', 110, 0, { width: 40 });
    const wide = note(0, 0, 380, 60);
    const line = edge('note', 'host', [
      { x: 190, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 20 },
      { x: 50, y: 20 },
    ]);
    const band = lane(150, 0, 800, 160);
    run([band, host, wall, wide], [line], true);

    expect(line.points).toHaveLength(4);
    expect(band.height).toBeGreaterThan(160);
    expect(band.height).toBeLessThan(160 + 60);
  });
});
