import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { placeLabelsLast } from '../labelsLast.js';

interface Point {
  x: number;
  y: number;
}

const label = (id: string, x: number, y: number, width = 60, height = 20): Node =>
  ({ id, x, y, width, height, isEdgeLabel: true, isGroup: false }) as unknown as Node;

const edge = (id: string, points: Point[], labelNodeId?: string) => ({
  id,
  start: 'a',
  end: 'b',
  points,
  ...(labelNodeId ? { labelNodeId } : {}),
});

const run = (nodes: Node[], edges: ReturnType<typeof edge>[], room = true) => {
  const layout = { nodes, edges, config: {} } as unknown as LayoutData;
  const unplaced = placeLabelsLast(layout, new Map(nodes.map((n) => [n.id, n])), { room });
  return { layout, unplaced };
};

describe('placeLabelsLast', () => {
  it('leaves a label that lies on nothing where it is', () => {
    const name = label('name', 200, 0);
    run(
      [name],
      [
        edge(
          'own',
          [
            { x: 0, y: 0 },
            { x: 400, y: 0 },
          ],
          'name'
        ),
      ]
    );
    expect([name.x, name.y]).toEqual([200, 0]);
  });

  it('slides a label along its line off another line', () => {
    const name = label('name', 200, 0);
    const { unplaced } = run(
      [name],
      [
        edge(
          'own',
          [
            { x: 0, y: 0 },
            { x: 400, y: 0 },
          ],
          'name'
        ),
        edge('across', [
          { x: 200, y: -100 },
          { x: 200, y: 100 },
        ]),
      ]
    );
    expect(unplaced.size).toBe(0);
    expect(name.y).toBe(0);
    expect(Math.abs(name.x! - 200)).toBeGreaterThan(30);
  });

  it('makes room at a line that runs beside its own, and moves that line away', () => {
    // Two level lines 12 px apart: a 20 px label on one lies on the other wherever it goes.
    const name = label('name', 200, 0);
    const { layout, unplaced } = run(
      [name],
      [
        edge(
          'own',
          [
            { x: -10, y: 0 },
            { x: 410, y: 0 },
          ],
          'name'
        ),
        edge('beside', [
          { x: -10, y: 12 },
          { x: 410, y: 12 },
        ]),
      ]
    );
    expect(unplaced.size).toBe(0);
    expect(name.y).toBe(0);
    // Clear of the label, which reaches 10 px under its line, with room to spare.
    expect(layout.edges[1].points![0].y).toBeGreaterThan(12 + 10);
  });

  it('writes a label beside its line where another runs too close and no strip parts them', () => {
    // Two lines leave one gateway 12.5 px apart: a strip between them would take the gateway
    // apart. The label goes right above its own line, away from the other.
    const gateway = {
      id: 'g',
      x: -25,
      y: 0,
      width: 50,
      height: 50,
      isGroup: false,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 50, height: 50 } },
    } as unknown as Node;
    const name = label('name', 200, 0, 60, 44);
    const edges = [
      edge(
        'own',
        [
          { x: 0, y: 0 },
          { x: 400, y: 0 },
        ],
        'name'
      ),
      edge('beside', [
        { x: 0, y: 12.5 },
        { x: 400, y: 12.5 },
      ]),
    ];
    const before = JSON.stringify(edges);
    const { unplaced } = run([gateway, name], edges);
    expect(unplaced.size).toBe(0);
    expect([name.x, name.y]).toEqual([200, -25]);
    expect(JSON.stringify(edges)).toBe(before);
  });

  it('leaves everything as it was when no room helps', () => {
    const name = label('name', 200, 0);
    const edges = [
      edge(
        'own',
        [
          { x: 0, y: 0 },
          { x: 400, y: 0 },
        ],
        'name'
      ),
      // A line along the whole of its own, on it: no strip takes it away.
      edge('on', [
        { x: -50, y: 0 },
        { x: 450, y: 0 },
      ]),
    ];
    const before = JSON.stringify(edges);
    const { unplaced } = run([name], edges);
    expect(unplaced.has('name')).toBe(true);
    expect([name.x, name.y]).toEqual([200, 0]);
    expect(JSON.stringify(edges)).toBe(before);
  });
});
