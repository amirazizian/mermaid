import { describe, expect, it } from 'vitest';
import { cropEdgeEndsToShapes } from '../direction/endpointClip.js';
import { misleadingScore, repairMisleadingRoutes } from '../direction/routeRepair.js';
import { crossesAlongATrack, segmentEntersRect, sharedLength } from '../direction/vertexPorts.js';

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

const task = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
  id,
  x,
  y,
  width: 100,
  height: 80,
  metadata: { endpointProfile: 'flat' },
  ...extra,
});

const pointed = (id: string, x: number, y: number, size: number, metadata = {}) => ({
  id,
  x,
  y,
  width: size,
  height: size,
  metadata: {
    endpointProfile: 'vertex',
    drawnExtent: { width: size, height: size },
    ...metadata,
  },
});

const nodes = (...list: { id: string }[]) => new Map<string, any>(list.map((n) => [n.id, n]));

const rectOf = (n: { x: number; y: number; width: number; height: number }) => ({
  left: n.x - n.width / 2,
  right: n.x + n.width / 2,
  top: n.y - n.height / 2,
  bottom: n.y + n.height / 2,
});

const enters = (points: Point[], node: Parameters<typeof rectOf>[0]) =>
  points.some((p, i) => i > 0 && segmentEntersRect(points[i - 1], p, rectOf(node), 2));

const shared = (a: Point[], b: Point[]) => {
  let sum = 0;
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      sum += sharedLength(a[i - 1], a[i], b[j - 1], b[j]);
    }
  }
  return sum;
};

const path = (...xy: [number, number][]): Point[] => xy.map(([x, y]) => ({ x, y }));

const distanceToBorder = (p: Point, node: Parameters<typeof rectOf>[0]) => {
  const r = rectOf(node);
  return Math.min(
    ...[p.x - r.left, p.x - r.right].map((d) =>
      p.y >= r.top && p.y <= r.bottom ? Math.abs(d) : 1e9
    ),
    ...[p.y - r.top, p.y - r.bottom].map((d) =>
      p.x >= r.left && p.x <= r.right ? Math.abs(d) : 1e9
    )
  );
};

describe('repairMisleadingRoutes', () => {
  it('takes a flow out from behind a task it has nothing to do with', () => {
    const [a, b, c] = [task('a', 0, 0), task('b', 200, 0), task('c', 400, 0)];
    const flow: TestEdge = { id: 'f', start: 'a', end: 'c', points: path([50, 0], [350, 0]) };
    repairMisleadingRoutes([flow], nodes(a, b, c));
    expect(enters(flow.points, b)).toBe(false);
    expect(distanceToBorder(flow.points[0], a)).toBeLessThan(1);
    expect(distanceToBorder(flow.points[flow.points.length - 1], c)).toBeLessThan(1);
  });

  it('gives a task and a gateway that flow back to each other a line each', () => {
    const [a, g] = [task('a', 0, 0), pointed('g', 175, 0, 50)];
    const out: TestEdge = {
      id: 'f',
      start: 'a',
      end: 'g',
      points: path([50, 0], [74, 0], [74, -37], [175, -37], [175, -25]),
    };
    const back: TestEdge = { id: 'b', start: 'g', end: 'a', points: path([150, 0], [50, 0]) };
    repairMisleadingRoutes([out, back], nodes(a, g));
    expect(shared(out.points, back.points)).toBeLessThan(8);
  });

  it('leaves a route that does not mislead exactly as it is', () => {
    const [a, b, c] = [task('a', 0, 0), task('b', 200, 0), task('c', 400, 0)];
    const straight: TestEdge = { id: 'f', start: 'a', end: 'b', points: path([50, 0], [150, 0]) };
    // It detours and turns often, which is for the pass before this one to judge.
    const winding: TestEdge = {
      id: 'g',
      start: 'b',
      end: 'c',
      points: path([200, -40], [200, -90], [300, -90], [300, -70], [400, -70], [400, -40]),
    };
    const before = structuredClone([straight, winding]);
    repairMisleadingRoutes([straight, winding], nodes(a, b, c));
    expect([straight, winding]).toEqual(before);
  });

  it('draws two flows that cross apart, where they ran close beside each other', () => {
    // Each gateway flows to the shape under the other, down tracks 6px apart.
    const left = pointed('left', 0, 0, 50);
    const right = pointed('right', 135, 0, 50);
    const end = pointed('end', 100, 143, 36);
    const work = task('work', -4, 143);
    const toEnd: TestEdge = {
      id: 'a',
      start: 'left',
      end: 'end',
      points: [
        { x: 25, y: 0 },
        { x: 88, y: 0 },
        { x: 88, y: 101 },
        { x: 100, y: 101 },
        { x: 100, y: 125 },
      ],
    };
    const toWork: TestEdge = {
      id: 'b',
      start: 'right',
      end: 'work',
      points: [
        { x: 110, y: 0 },
        { x: 82, y: 0 },
        { x: 82, y: 79 },
        { x: -4, y: 79 },
        { x: -4, y: 103 },
      ],
    };
    const beside = () =>
      toEnd.points
        .slice(1)
        .flatMap((p, i) =>
          toWork.points
            .slice(1)
            .map((q, j) => sharedLength(toEnd.points[i], p, toWork.points[j], q, 9))
        )
        .reduce((a, b) => a + b, 0);
    expect(beside()).toBeGreaterThan(70);
    repairMisleadingRoutes([toEnd, toWork], nodes(left, right, end, work));
    expect(beside()).toBeLessThanOrEqual(20);
  });

  it('takes a message over the caption of an event rather than through its flow', () => {
    const pool = {
      id: 'pool',
      isGroup: true,
      x: 0,
      y: 200,
      width: 400,
      height: 400,
      groupTitleRect: { left: -200, right: 200, top: 0, bottom: 21 },
    };
    const sender = { id: 'sender', isGroup: true, x: 300, y: 200, width: 100, height: 400 };
    const event = (id: string, x: number) => ({
      ...pointed(id, x, 84, 36),
      width: 60,
      height: 96,
      parentId: 'pool',
    });
    const [first, second] = [event('first', -100), event('second', 50)];
    const next = { ...task('next', 50, 212), parentId: 'pool' };
    const flow: TestEdge = {
      id: 'f',
      start: 'second',
      end: 'next',
      points: [
        { x: 50, y: 102 },
        { x: 50, y: 172 },
      ],
    };
    const message: TestEdge = {
      id: 'm',
      start: 'sender',
      end: 'first',
      points: [
        { x: 250, y: 120 },
        { x: -54, y: 120 },
        { x: -54, y: 84 },
        { x: -82, y: 84 },
      ],
    };
    repairMisleadingRoutes([flow, message], nodes(pool, sender, first, second, next), 'TB');
    const level = message.points[0].y;
    expect(level).toBeGreaterThan(21);
    expect(level).toBeLessThan(84 - 18);
    expect(message.points[message.points.length - 1]).toEqual({ x: -82, y: 84 });
  });

  it('lets two flows to one target share a track', () => {
    const [a, b, c] = [task('a', 0, 0), task('b', 0, 200), task('c', 300, 100)];
    const first: TestEdge = {
      id: 'f',
      start: 'a',
      end: 'c',
      points: path([50, 0], [150, 0], [150, 100], [250, 100]),
    };
    const second: TestEdge = {
      id: 'g',
      start: 'b',
      end: 'c',
      points: path([50, 200], [150, 200], [150, 100], [250, 100]),
    };
    const before = structuredClone([first, second]);
    repairMisleadingRoutes([first, second], nodes(a, b, c));
    expect([first, second]).toEqual(before);
  });

  it('draws the flow of a boundary event back to its own task outside the task', () => {
    const host = task('t', 0, 0);
    const timer = pointed('b', 20, 40, 36, {});
    const flow: TestEdge = { id: 'f', start: 'b', end: 't', points: path([20, 22], [20, 40]) };
    repairMisleadingRoutes([flow], nodes(host, timer));
    expect(enters(flow.points, host)).toBe(false);
    expect(Math.max(...flow.points.map((p) => p.y))).toBeGreaterThan(60);
  });

  it('takes a message to a participant past the tasks and participants in between', () => {
    const band = (id: string, y: number, role: string, parentId?: string) => ({
      id,
      x: 150,
      y,
      width: 400,
      height: 120,
      isGroup: true,
      metadata: { swimlaneRole: role },
      ...(parentId ? { parentId } : {}),
    });
    const sender = task('a', 100, 0, { parentId: 'shop' });
    const below = task('b', 100, 130, { parentId: 'shop' });
    const shop = { ...band('shop', 65, 'pool'), height: 250 };
    const bank = band('bank', 300, 'pool');
    const message: TestEdge = {
      id: 'm',
      start: 'a',
      end: 'bank',
      points: path([100, 40], [100, 240]),
    };
    repairMisleadingRoutes([message], nodes(shop, sender, below, bank));
    expect(enters(message.points, below)).toBe(false);
    expect(distanceToBorder(message.points[message.points.length - 1], bank)).toBeLessThan(1);
  });

  it('parts two messages that share a track through a participant between their ends', () => {
    // Four participants one under the other. Each message passes the ones between its ends, as
    // it must, and both were drawn up one track. The participants are too wide to go round.
    const band = (id: string, y: number) => ({
      id,
      x: 150,
      y,
      width: 2000,
      height: 120,
      isGroup: true,
      metadata: { laneRole: 'pool' },
    });
    const [shop, carrier, bank, post] = ['shop', 'carrier', 'bank', 'post'].map((id, i) =>
      band(id, 60 + 140 * i)
    );
    const first = task('a', 80, 60, { parentId: 'shop' });
    const second = task('b', 220, 60, { parentId: 'shop' });
    const fromBank: TestEdge = {
      id: 'm1',
      start: 'bank',
      end: 'a',
      points: path([150, 280], [150, 130], [80, 130], [80, 100]),
    };
    const fromPost: TestEdge = {
      id: 'm2',
      start: 'post',
      end: 'b',
      points: path([150, 420], [150, 130], [220, 130], [220, 100]),
    };
    expect(shared(fromBank.points, fromPost.points)).toBeGreaterThan(100);
    repairMisleadingRoutes(
      [fromBank, fromPost],
      nodes(shop, carrier, bank, post, first, second),
      'LR'
    );
    expect(shared(fromBank.points, fromPost.points)).toBeLessThan(6);
    // Each still ends on its own task and starts on its own participant.
    expect(distanceToBorder(fromBank.points.at(-1)!, first)).toBeLessThan(1);
    expect(distanceToBorder(fromPost.points.at(-1)!, second)).toBeLessThan(1);
    expect(distanceToBorder(fromBank.points[0], bank)).toBeLessThan(1);
    expect(distanceToBorder(fromPost.points[0], post)).toBeLessThan(1);
  });

  it('leaves edges between nodes that declare no endpoint profile alone', () => {
    const plain = (id: string, x: number) => ({ id, x, y: 0, width: 100, height: 80 });
    const flow: TestEdge = { id: 'f', start: 'a', end: 'c', points: path([50, 0], [350, 0]) };
    repairMisleadingRoutes([flow], nodes(plain('a', 0), plain('b', 200), plain('c', 400)));
    expect(flow.points).toEqual(path([50, 0], [350, 0]));
  });
});

describe('cropEdgeEndsToShapes', () => {
  it('carries a route that only touches the side of the layout box on to the drawn shape', () => {
    // The box reserves 152px for a shape drawn 100px wide, and the route comes up along its side.
    const target = task('b', 212, 0, {
      width: 152,
      metadata: { endpointProfile: 'flat', drawnExtent: { width: 100, height: 80 } },
    });
    const flow: TestEdge = {
      id: 'f',
      start: 'a',
      end: 'b',
      points: path([50, 188], [136, 188], [136, 0]),
    };
    cropEdgeEndsToShapes([flow], nodes(task('a', 0, 188), target));
    expect(flow.points[flow.points.length - 1]).toEqual({ x: 162, y: 0 });
  });
});

describe('repairMisleadingRoutes at a slanted side', () => {
  it('leaves a flow that meets a gateway on a slanted side where it is', () => {
    // Out of the lower right side of the gateway, down and across into the task: the stretch
    // inside the gateway's box is the flow's own end, not a run under its shape.
    const gateway = pointed('g', 0, 0, 50, { oneLinePerVertex: true, slantedSides: true });
    const target = task('t', 200, 150);
    const route = path([12.5, 12.5], [12.5, 12.5], [12.5, 150], [150, 150]);
    const flow: TestEdge = { id: 'f', start: 'g', end: 't', points: route.map((p) => ({ ...p })) };
    repairMisleadingRoutes([flow], nodes(gateway, target));
    expect(flow.points).toEqual(route);
  });
});

describe("misleadingScore beside a note's line", () => {
  it('counts a track shared with it half of one shared with a flow', () => {
    // A note's line is as a rule drawn afresh once the flows are final: where a flow has to
    // share a track, it shares the note's line before another flow's.
    const [a, c] = [task('a', 0, 0), task('c', 300, 0)];
    const end = (node: ReturnType<typeof task>) => ({
      id: node.id,
      node,
      rect: rectOf(node),
      isBand: false,
    });
    const route = path([50, 0], [250, 0]);
    const along = path([60, -100], [60, 0], [160, 0], [160, 100]);
    const score = (provisional: boolean) =>
      misleadingScore(route, {
        ends: [end(a), end(c)],
        shapes: [],
        texts: [],
        others: [{ points: along, related: false, provisional }],
      });
    expect(score(false)).toBeGreaterThan(0);
    expect(score(true)).toBe(score(false) / 2);
  });
});

describe('repairMisleadingRoutes at a crossing hidden in a shared stretch', () => {
  it('routes a flow afresh that crosses another along a few pixels of its track', () => {
    // The level flow turns onto the upright one for 7 px and leaves it on the other side: too
    // short to count as a shared track, but the two are drawn as one line through the turns.
    const [a, b, c, d] = [
      task('a', 0, 0),
      task('b', 0, 400),
      task('c', -300, 200),
      task('d', 300, 207),
    ];
    const upright: TestEdge = { id: 'u', start: 'a', end: 'b', points: path([0, 40], [0, 360]) };
    const level: TestEdge = {
      id: 'l',
      start: 'c',
      end: 'd',
      points: path([-250, 200], [0, 200], [0, 207], [250, 207]),
    };
    expect(crossesAlongATrack(level.points, upright.points)).toBe(true);
    repairMisleadingRoutes([upright, level], nodes(a, b, c, d));
    expect(crossesAlongATrack(level.points, upright.points)).toBe(false);
    expect(shared(level.points, upright.points)).toBe(0);
  });
});
