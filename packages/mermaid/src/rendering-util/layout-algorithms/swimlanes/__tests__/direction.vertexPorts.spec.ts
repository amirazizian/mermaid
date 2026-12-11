import { describe, expect, it } from 'vitest';
import { meetDiamondsAtTheirVertex } from '../direction/endpointClip.js';
import {
  assignSides,
  costOfWay,
  crossesAlongATrack,
  oneTrackCost,
  tangleCost,
} from '../direction/vertexPorts.js';
import type { VertexContext, VertexSide, VertexWay } from '../direction/vertexPorts.js';

interface Point {
  x: number;
  y: number;
}

interface TestEdge {
  id: string;
  start: string;
  end: string;
  points: Point[];
}

const edge = (id: string, start: string, end: string, ...points: Point[]): TestEdge => ({
  id,
  start,
  end,
  points,
});

/** A pointed node that asks for one line per vertex and writes its caption below. */
const gateway = {
  id: 'g',
  x: 100,
  y: 100,
  width: 120,
  height: 158,
  metadata: {
    endpointProfile: 'vertex',
    oneLinePerVertex: true,
    captionBelow: true,
    drawnExtent: { width: 50, height: 50 },
  },
};

const flat = (id: string, x: number, y: number, width: number, height: number) => ({
  id,
  x,
  y,
  width,
  height,
  metadata: { endpointProfile: 'flat' },
});

const nodes = (...list: { id: string }[]) => new Map(list.map((node) => [node.id, node]));

describe('a vertex for each flow of a gateway', () => {
  it('leaves by the vertex facing the flow, not round the shape', () => {
    // In from the left, one flow out to the right and one down to the right. The router began
    // the second beside the shape's bottom-left corner; it should leave by the bottom vertex
    // and never pass above the centre or left of the shape.
    const incoming = edge('in', 'a', 'g', { x: -100, y: 100 }, { x: 75, y: 100 });
    const right = edge('right', 'g', 'b', { x: 125, y: 100 }, { x: 300, y: 100 });
    const lower = edge(
      'lower',
      'g',
      'c',
      { x: 64, y: 125 },
      { x: 64, y: 146 },
      { x: 237, y: 146 },
      { x: 237, y: 215 },
      { x: 285, y: 215 }
    );
    meetDiamondsAtTheirVertex(
      [incoming, right, lower],
      nodes(
        gateway,
        flat('a', -160, 100, 120, 80),
        flat('b', 360, 100, 120, 80),
        flat('c', 345, 215, 120, 80)
      )
    );
    expect(lower.points[0]).toEqual({ x: 100, y: 125 });
    for (const point of lower.points) {
      expect(point.y).toBeGreaterThanOrEqual(100);
      expect(point.x).toBeGreaterThanOrEqual(75);
    }
    expect(right.points[0]).toEqual({ x: 125, y: 100 });
    expect(incoming.points.at(-1)).toEqual({ x: 75, y: 100 });
  });

  it('runs straight on into a flat node the vertex lines up with', () => {
    // The route goes up, over and down into the target's far side; the target lies straight
    // below the bottom vertex.
    const event = {
      id: 's',
      x: 0,
      y: 0,
      width: 90,
      height: 96,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
    };
    const target = flat('t', 0, 300, 300, 200);
    const flow = edge(
      'f',
      's',
      't',
      { x: 0, y: -18 },
      { x: 0, y: -40 },
      { x: 200, y: -40 },
      { x: 200, y: 300 },
      { x: 150, y: 300 }
    );
    meetDiamondsAtTheirVertex([flow], nodes(event, target));
    expect(flow.points).toEqual([
      { x: 0, y: 18 },
      { x: 0, y: 200 },
    ]);
  });

  it("keeps clear of the far end's side, as of its own node's", () => {
    // From the left face of a task above and to the right, into an event below it. Running down
    // close beside the task's left face is shorter than one turn out of its bottom face, but
    // hugs the task.
    const event = {
      id: 'e',
      x: 0,
      y: 582,
      width: 76,
      height: 96,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
    };
    const task = flat('t', 83, 454, 136, 80);
    const flow = edge('f', 't', 'e', { x: 15, y: 454 }, { x: 6, y: 454 }, { x: 6, y: 564 });
    meetDiamondsAtTheirVertex([flow], nodes(event, task));
    expect(flow.points[0].y).toBe(494);
    expect(flow.points.at(-1)).toEqual({ x: 18, y: 582 });
  });
});

/** An event on the bottom border of a host shape, with room for its caption under it. */
const boundaryEvent = (x: number, y: number) => ({
  id: 'b',
  x,
  y,
  width: 46,
  height: 96,
  metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
});

describe('a vertex way past the shapes and texts round it', () => {
  it('does not run along the border of the shape an event sits on', () => {
    // The event sits on the bottom border of a big frame; the target lies to the right at the
    // border's height. Straight on would run along the border for the frame's width.
    const frame = flat('f', 0, 0, 400, 200);
    const target = flat('t', 500, 100, 120, 80);
    const flow = edge('m', 'b', 't', { x: 118, y: 100 }, { x: 440, y: 100 });
    meetDiamondsAtTheirVertex([flow], nodes(boundaryEvent(100, 100), frame, target));
    for (let i = 0; i < flow.points.length - 1; i++) {
      const [a, b] = [flow.points[i], flow.points[i + 1]];
      const alongBorder = Math.abs(a.y - 100) < 10 && Math.abs(b.y - 100) < 10;
      const overFrame = Math.min(a.x, b.x) < 200;
      expect(alongBorder && overFrame).toBe(false);
    }
  });

  // The event sits on the bottom border of a task; its caption is written under it. The flow
  // leaves downward and turns to the right, to an event level with the task.
  const captionCase = (...more: { id: string }[]) => {
    const task = flat('t', 36, 0, 121, 80);
    const target = {
      id: 'e',
      x: 164,
      y: 0,
      width: 36,
      height: 96,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
    };
    const flow = edge('m', 'b', 'e', { x: 54, y: 48 }, { x: 164, y: 48 }, { x: 164, y: 18 });
    meetDiamondsAtTheirVertex([flow], nodes(boundaryEvent(36, 40), task, target, ...more));
    const caption = { left: 13, right: 59, top: 58, bottom: 88 };
    return flow.points.some((a, i) => {
      const b = flow.points[i + 1];
      return (
        i > 0 &&
        b !== undefined &&
        Math.max(a.x, b.x) > caption.left &&
        Math.min(a.x, b.x) < caption.right &&
        Math.max(a.y, b.y) > caption.top &&
        Math.min(a.y, b.y) < caption.bottom
      );
    });
  };

  it('turns in its own caption where the caption can move aside, to below the left', () => {
    expect(captionCase()).toBe(true);
  });

  it('turns past its own caption where the caption has nowhere to go', () => {
    // A node under the left of the event takes the one place the caption could move to.
    expect(captionCase(flat('x', -5, 73, 30, 30))).toBe(false);
  });
});

describe('a vertex way that turns back', () => {
  it('comes in by a vertex it shares rather than run round the node to the far one', () => {
    // An event with flows in from above, below and the left. One more comes from the lower
    // left: in by the left vertex it runs along the flow already there; in by the right one it
    // runs round the event. Running round is worse.
    const event = {
      id: 'e',
      x: 0,
      y: 0,
      width: 76,
      height: 96,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
    };
    const sources = ['a', 'b', 'c', 'd'].map((id, k) => flat(id, -400, k * 300 - 400, 100, 60));
    const above = edge('A', 'a', 'e', { x: -200, y: -100 }, { x: 0, y: -100 }, { x: 0, y: -18 });
    const below = edge('B', 'b', 'e', { x: 0, y: 200 }, { x: 0, y: 18 });
    const left = edge('C', 'c', 'e', { x: -200, y: 0 }, { x: -18, y: 0 });
    const lowerLeft = edge(
      'D',
      'd',
      'e',
      { x: -200, y: 60 },
      { x: -100, y: 60 },
      { x: -100, y: 0 },
      { x: -18, y: 0 }
    );
    meetDiamondsAtTheirVertex([above, below, left, lowerLeft], nodes(event, ...sources));
    expect(lowerLeft.points.at(-1)).not.toEqual({ x: 18, y: 0 });
  });
});

describe('a gateway branching to both sides below it', () => {
  it('leaves by the side vertices, not down past a target and hooking into its side', () => {
    // Down from the bottom vertex and in by the near side of the lower-left task is the
    // shortest way, but it runs down beside that task and hooks into its face near a corner.
    const wide = { ...gateway, x: 0, y: 263, width: 235, height: 110 };
    const lowerLeft = flat('l', -85, 454, 131, 80);
    const lowerRight = flat('r', 83, 454, 136, 80);
    const above = flat('a', 0, 96, 120, 80);
    const incoming = edge('in', 'a', 'g', { x: 0, y: 136 }, { x: 0, y: 238 });
    const right = edge(
      'right',
      'g',
      'r',
      { x: 25, y: 263 },
      { x: 117, y: 263 },
      { x: 117, y: 414 }
    );
    const left = edge('left', 'g', 'l', { x: 0, y: 288 }, { x: 0, y: 430 }, { x: -20, y: 430 });
    meetDiamondsAtTheirVertex([incoming, right, left], nodes(wide, lowerLeft, lowerRight, above));
    expect(left.points[0]).toEqual({ x: -25, y: 263 });
    expect(right.points[0]).toEqual({ x: 25, y: 263 });
  });
});

describe('a gateway that may be met on its slanted sides', () => {
  // In from the left; out to the right, up, down and down to the right. Its four vertices are
  // taken by the first four, so the fifth goes round the shape to a free vertex, or meets it on
  // the slanted side between the two it would have used.
  const fiveFlows = (metadata: Record<string, unknown>) => {
    const node = { ...gateway, metadata: { ...gateway.metadata, ...metadata } };
    const flows = {
      incoming: edge('in', 'a', 'g', { x: -100, y: 100 }, { x: 75, y: 100 }),
      right: edge('right', 'g', 'b', { x: 125, y: 100 }, { x: 300, y: 100 }),
      up: edge('up', 'g', 'u', { x: 100, y: 75 }, { x: 100, y: -110 }),
      down: edge('down', 'g', 'd', { x: 100, y: 125 }, { x: 100, y: 310 }),
      lower: edge(
        'lower',
        'g',
        'c',
        { x: 64, y: 125 },
        { x: 64, y: 146 },
        { x: 237, y: 146 },
        { x: 237, y: 215 },
        { x: 285, y: 215 }
      ),
    };
    meetDiamondsAtTheirVertex(
      Object.values(flows),
      nodes(
        node,
        flat('a', -160, 100, 120, 80),
        flat('b', 360, 100, 120, 80),
        flat('u', 100, -150, 120, 80),
        flat('d', 100, 350, 120, 80),
        flat('c', 345, 215, 120, 80)
      )
    );
    return flows;
  };

  it('meets it on the side facing the far end, doubled there, not round the shape', () => {
    const { lower, right, down } = fiveFlows({ slantedSides: true });
    expect(lower.points[0]).toEqual({ x: 112.5, y: 112.5 });
    expect(lower.points[1]).toEqual({ x: 112.5, y: 112.5 });
    for (const point of lower.points) {
      expect(point.y).toBeGreaterThanOrEqual(100);
      expect(point.x).toBeGreaterThanOrEqual(100);
    }
    expect(right.points[0]).toEqual({ x: 125, y: 100 });
    expect(down.points[0]).toEqual({ x: 100, y: 125 });
  });

  it('keeps to the vertices on a gateway that does not allow it', () => {
    const { lower } = fiveFlows({});
    const vertices = [
      { x: 100, y: 75 },
      { x: 100, y: 125 },
      { x: 75, y: 100 },
      { x: 125, y: 100 },
    ];
    expect(vertices).toContainEqual(lower.points[0]);
  });

  it('leaves a gateway with one flow in and two out as it does without them', () => {
    const run = (metadata: Record<string, unknown>) => {
      const node = { ...gateway, metadata: { ...gateway.metadata, ...metadata } };
      const flows = [
        edge('in', 'a', 'g', { x: -100, y: 100 }, { x: 75, y: 100 }),
        edge('right', 'g', 'b', { x: 125, y: 100 }, { x: 300, y: 100 }),
        edge('lower', 'g', 'c', { x: 64, y: 125 }, { x: 64, y: 146 }, { x: 285, y: 146 }),
      ];
      meetDiamondsAtTheirVertex(
        flows,
        nodes(
          node,
          flat('a', -160, 100, 120, 80),
          flat('b', 360, 100, 120, 80),
          flat('c', 345, 215, 120, 80)
        )
      );
      return flows.map((f) => f.points);
    };
    expect(run({ slantedSides: true })).toEqual(run({}));
  });
});

describe('assignSides on a node that asks for one line per place', () => {
  const way = (side: VertexSide, cost: number, port?: string): VertexWay => ({
    side,
    port,
    cost,
    points: [
      { x: 0, y: cost },
      { x: 1, y: cost },
    ],
  });

  it('keeps a vertex over a slanted side that costs the same', () => {
    const only = new Map<string, VertexWay>([
      ['bottom-right', way('right', 10, 'bottom-right')],
      ['right', way('right', 10)],
    ]);
    expect(assignSides([only], true)[0]?.port).toBeUndefined();
  });

  it('gives a second line the slanted side rather than the vertex the first one holds', () => {
    const first = new Map<string, VertexWay>([['right', way('right', 10)]]);
    const second = new Map<string, VertexWay>([
      ['right', way('right', 20)],
      ['bottom-right', way('right', 90, 'bottom-right')],
    ]);
    const [a, b] = assignSides([first, second], true);
    expect(a?.side).toBe('right');
    expect(b?.port).toBe('bottom-right');
  });
});

describe('a line that arrives at an event and one that leaves it', () => {
  it('take a vertex each, where sharing one would cost a turn less', () => {
    // A flow leaves to the right. Another arrives from below on the right and turns into the
    // right vertex, as a third already holds the bottom one: from a vertex they share the two
    // run on one track, and the one that arrives is taken to go on along the one that leaves.
    const event = {
      id: 'e',
      x: 0,
      y: 0,
      width: 36,
      height: 36,
      metadata: { endpointProfile: 'vertex', drawnExtent: { width: 36, height: 36 } },
    };
    const out = edge('out', 'e', 'b', { x: 18, y: 0 }, { x: 300, y: 0 });
    const below = edge('below', 'd', 'e', { x: 0, y: 40 }, { x: 0, y: 18 });
    const arriving = edge(
      'arriving',
      'c',
      'e',
      { x: 30, y: 570 },
      { x: 30, y: 0 },
      { x: 18, y: 0 }
    );
    meetDiamondsAtTheirVertex(
      [out, below, arriving],
      nodes(event, flat('b', 360, 0, 120, 80), flat('d', 0, 60, 40, 40), flat('c', 30, 600, 40, 60))
    );
    expect(arriving.points.at(-1)).not.toEqual(out.points[0]);
    expect(oneTrackCost(arriving.points, out.points)).toBe(0);
  });
});

describe('oneTrackCost', () => {
  const level = (y: number, from: number, to: number) => [
    { x: from, y },
    { x: to, y },
  ];

  it('counts two lines that run on one track for more than where they would cross', () => {
    expect(oneTrackCost(level(0, 0, 100), level(0, 88, 200))).toBeGreaterThan(0);
    expect(oneTrackCost(level(0, 0, 100), level(2, 0, 100))).toBeGreaterThan(
      oneTrackCost(level(0, 0, 100), level(0, 88, 200))
    );
  });

  it('counts nothing for lines that meet for a few pixels, or run apart', () => {
    expect(oneTrackCost(level(0, 0, 100), level(0, 94, 200))).toBe(0);
    expect(oneTrackCost(level(0, 0, 100), level(12.5, 0, 100))).toBe(0);
  });
});

describe('tangleCost', () => {
  const other = [
    { x: 0, y: 0 },
    { x: 400, y: 0 },
  ];

  it('counts a line that runs close beside another and crosses it where that ends', () => {
    const route = [
      { x: 100, y: 6 },
      { x: 160, y: 6 },
      { x: 160, y: -80 },
    ];
    expect(tangleCost(route, other)).toBeGreaterThan(0);
  });

  it('counts nothing where the crossing is plain to see, far from where the two run close', () => {
    const route = [
      { x: 20, y: -80 },
      { x: 20, y: 80 },
      { x: 300, y: 80 },
      { x: 300, y: 6 },
      { x: 380, y: 6 },
    ];
    expect(tangleCost(route, other)).toBe(0);
  });

  it('tells a line that crosses another along a few pixels the two share', () => {
    const upright = [
      { x: 0, y: -100 },
      { x: 0, y: 100 },
    ];
    // In from the left, 7 px down the other's track, and out to the right.
    const through = [
      { x: -50, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 7 },
      { x: 50, y: 7 },
    ];
    // In from the left, 7 px down the other's track, and back to the left: no crossing.
    const back = [
      { x: -50, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 7 },
      { x: -50, y: 7 },
    ];
    expect(crossesAlongATrack(through, upright)).toBe(true);
    expect(crossesAlongATrack(upright, through)).toBe(true);
    expect(crossesAlongATrack(back, upright)).toBe(false);
  });

  it('costs a way less than running through a shape does', () => {
    const context: VertexContext = {
      vertexAt: () => undefined,
      ownShape: { left: -18, right: 18, top: -18, bottom: 18 },
      ownId: 'n',
      obstacles: [{ id: 'o', shape: { left: 60, right: 120, top: 40, bottom: 100 } }],
      exempt: () => new Set(['n']),
      farEnd: () => 'far',
      otherRoutes: () => [],
      sideCost: () => 0,
    };
    const beside = [
      { x: 18, y: 0 },
      { x: 200, y: 0 },
    ];
    const tangling = [
      { x: 0, y: -18 },
      { x: 0, y: -24 },
      { x: 150, y: -24 },
      { x: 150, y: 200 },
    ];
    const throughTheShape = [
      { x: 0, y: 18 },
      { x: 0, y: 70 },
      { x: 150, y: 70 },
      { x: 150, y: 200 },
    ];
    const along = [
      { x: -40, y: -30 },
      { x: 120, y: -30 },
      { x: 120, y: 30 },
    ];
    expect(tangleCost(tangling, along)).toBeGreaterThan(0);
    expect(costOfWay(tangling, context, {}, [beside, along])).toBeLessThan(
      costOfWay(throughTheShape, context, {}, [beside, along])
    );
  });
});
