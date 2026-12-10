import { describe, expect, it } from 'vitest';
import type { LayoutData, Node } from '../../../types.js';
import { settleArtifacts } from '../artifactPlacement.js';
import type { AnchorPin } from '../anchoredNodes.js';
import { pinParticipantEnds } from '../direction/routeRepair.js';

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

const lane = (id: string, x: number, y: number, width: number, height: number): Node =>
  ({ id, x, y, width, height, isGroup: true, metadata: { laneRole: 'lane' } }) as unknown as Node;

const note = (x: number, y: number, width: number, height: number, face = 'left'): Node =>
  shape('note', x, y, {
    width,
    height,
    metadata: {
      endpointProfile: 'flat',
      anchorTo: { hostId: 'host', gap: 18 },
      attachFace: face,
    },
  });

const pinOf = (node: Node, side: AnchorPin['side'] = 'bottom'): AnchorPin => ({
  nodeId: node.id,
  hostId: 'host',
  side,
  x: node.x!,
  y: node.y!,
  outward: { x: 0, y: 1 },
});

const layoutOf = (nodes: Node[], edges: unknown[] = []) =>
  ({ nodes, edges, config: {} }) as unknown as LayoutData;

const boxOf = (n: Node) => ({
  left: n.x! - n.width! / 2,
  right: n.x! + n.width! / 2,
  top: n.y! - n.height! / 2,
  bottom: n.y! + n.height! / 2,
});

const overlap = (a: Node, b: Node) => {
  const [p, q] = [boxOf(a), boxOf(b)];
  return p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top;
};

const within = (inner: Node, outer: Node) => {
  const [p, q] = [boxOf(inner), boxOf(outer)];
  return p.left >= q.left && p.right <= q.right && p.top >= q.top && p.bottom <= q.bottom;
};

describe('settleArtifacts', () => {
  it('leaves a note that lies on nothing where it is', () => {
    const [host, free] = [shape('host', 0, 0), note(0, 120, 160, 60)];
    const pins = [pinOf(free)];
    const settled = settleArtifacts(
      layoutOf([lane('lane', 0, 0, 900, 600), host, free]),
      pins,
      'LR'
    );
    expect(settled).toEqual(pins);
    expect([free.x, free.y]).toEqual([0, 120]);
  });

  it('moves a note off a shape to a free place in the lane', () => {
    const host = shape('host', 0, 0);
    const other = shape('other', 0, 150);
    const covering = note(0, 130, 200, 100);
    const band = lane('lane', 0, 0, 1200, 700);
    settleArtifacts(layoutOf([band, host, other, covering]), [pinOf(covering)], 'LR');
    expect(overlap(covering, other)).toBe(false);
    expect(overlap(covering, host)).toBe(false);
    expect(within(covering, band)).toBe(true);
    expect([band.width, band.height]).toEqual([1200, 700]);
  });

  it('makes the lane larger when no place is free, and moves what lies below it', () => {
    const host = shape('host', 0, 0);
    const other = shape('other', 0, 110);
    const covering = note(0, 110, 300, 200);
    const band = lane('lane', 0, 50, 340, 240);
    const below = lane('below', 0, 270, 340, 200);
    const inBelow = shape('in-below', 0, 270, { parentId: 'below' });
    const flow = {
      id: 'f',
      start: 'host',
      end: 'in-below',
      points: [
        { x: 60, y: 40 },
        { x: 60, y: 230 },
      ],
    };
    settleArtifacts(
      layoutOf([band, below, host, other, covering, inBelow], [flow]),
      [pinOf(covering)],
      'LR'
    );
    expect(overlap(covering, other)).toBe(false);
    expect(within(covering, band)).toBe(true);
    expect(overlap(band, below)).toBe(false);
    expect(within(inBelow, below)).toBe(true);
    // The flow still ends at the shape that moved.
    expect(flow.points[1].y).toBe(inBelow.y! - 40);
    expect(flow.points[0]).toEqual({ x: 60, y: 40 });
  });

  it('turns the bracket of a moved note to its element', () => {
    const host = shape('host', 0, 0);
    const wall = shape('wall', 200, 0, { width: 240, height: 500 });
    const covering = note(150, 0, 160, 60);
    const band = lane('lane', 0, 0, 800, 140);
    settleArtifacts(layoutOf([band, host, wall, covering]), [pinOf(covering, 'right')], 'LR');
    expect(covering.x).toBeLessThan(-50);
    expect(covering.metadata!.attachFace).toBe('right');
  });
});

describe('pinParticipantEnds', () => {
  const corner = [
    { x: 60, y: 100 },
    { x: 60, y: 60 },
    { x: 0, y: 60 },
    { x: 0, y: 40 },
  ];

  it('doubles the end on a participant, which the renderer then leaves in place', () => {
    const edge = { start: 'pool', end: 'host', points: structuredClone(corner) };
    const nodes = new Map<string, Node>([
      ['pool', lane('pool', 0, 200, 600, 200)],
      ['host', shape('host', 0, 0)],
    ]);
    pinParticipantEnds([edge], nodes);
    expect(edge.points).toEqual([corner[0], ...corner]);
    pinParticipantEnds([edge], nodes);
    expect(edge.points).toEqual([corner[0], ...corner]);
  });

  it('leaves a layout of plain nodes alone', () => {
    const edge = { start: 'pool', end: 'host', points: structuredClone(corner) };
    const plain = shape('host', 0, 0, { metadata: {} });
    pinParticipantEnds(
      [edge],
      new Map([
        ['pool', lane('pool', 0, 200, 600, 200)],
        ['host', plain],
      ])
    );
    expect(edge.points).toEqual(corner);
  });
});
