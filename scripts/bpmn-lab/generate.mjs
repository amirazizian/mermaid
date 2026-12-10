/**
 * Makes random diagrams that read like real processes: a start, blocks of steps (decisions,
 * parallel work, waits, loops, sub-processes) that hand over between lanes, exceptions on the
 * steps, messages to other pools, and ends.
 */
import { randomFrom } from './random.mjs';

const VERBS = ['Check', 'Assess', 'Register', 'Approve', 'Send', 'Calculate', 'Archive', 'Request'];
const NOUNS = [
  'claim',
  'policy',
  'invoice',
  'documents',
  'payment',
  'customer data',
  'risk',
  'offer',
];
const TASKS = [
  undefined,
  undefined,
  'user',
  'user',
  'service',
  'send',
  'receive',
  'script',
  'rule',
];

export function generate(seed, { min = 8, max = 40 } = {}) {
  const r = randomFrom(seed);
  const target = r.int(min, max);
  const direction = r.chance(0.85) ? 'LR' : 'TB';
  const pooled = r.chance(0.5);
  const laneCount = r.int(1, 5);
  const containers = [];
  const contents = new Map();
  const flows = [];
  let count = 0;
  let made = 0;

  const container = (kind, id, label, parentId) => {
    const node = { kind, keyword: kind, id, label, parentId };
    containers.push(node);
    contents.set(id, []);
    return node;
  };
  const lanes = [];
  if (pooled) {
    container('pool', 'company', 'Company');
  }
  for (let i = 1; i <= laneCount; i++) {
    lanes.push(container('lane', `lane${i}`, `Team ${i}`, pooled ? 'company' : undefined).id);
  }
  let lane = r.pick(lanes);
  const handOver = () => {
    if (r.chance(0.35)) {
      lane = r.pick(lanes);
    }
  };

  const add = (kind, keyword, label, extra = {}, parentId = lane) => {
    const node = { kind, keyword, id: `n${++made}`, label, parentId, ...extra };
    contents.set(node.id, []);
    contents.get(parentId).push(node);
    count++;
    return node.id;
  };
  const words = () => {
    const label = `${r.pick(VERBS)} ${r.pick(NOUNS)}`;
    return r.chance(0.15) ? `${label} against the ${r.pick(NOUNS)} rules` : label;
  };
  const flow = (from, to, label) =>
    flows.push({ from, to, kind: 'sequence', ...(label ? { label } : {}) });

  const tasks = [];
  const loose = []; // exits of exception paths, joined to something later on
  const task = () => {
    handOver();
    const qualifier = r.pick(TASKS);
    const id = add('activity', 'task', words(), {
      ...(qualifier ? { qualifier } : {}),
      ...(r.chance(0.06) ? { loop: r.pick(['loop', 'parallel', 'sequential']) } : {}),
    });
    tasks.push(id);
    if (r.chance(0.14)) {
      const trigger = r.pick(['timer', 'error', 'message', 'escalation']);
      const boundary = add(
        'event',
        'boundary',
        trigger === 'timer' ? `${r.int(1, 30)} days` : 'Failed',
        {
          qualifier: trigger,
          ...(trigger !== 'error' && r.chance(0.4) ? { nonInterrupting: true } : {}),
        },
        id
      );
      const back = lane;
      handOver();
      const handler = r.chance(0.7) ? add('activity', 'task', words()) : undefined;
      if (handler) {
        flow(boundary, handler);
      }
      loose.push(handler ?? boundary);
      lane = back;
    }
    return id;
  };

  // A block has one way in and one way out. `undefined` out: every path of it has ended.
  const gateway = (keyword, label) => add('gateway', keyword, label);
  const sequence = (length, depth) => {
    let first;
    let last;
    for (let i = 0; i < length && count < target; i++) {
      const part = block(depth);
      first ??= part.in;
      if (last) {
        flow(last, part.in);
      }
      last = part.out;
      if (!last) {
        break;
      }
    }
    if (!first) {
      first = last = task();
    }
    return { in: first, out: last };
  };
  const split = (depth) => {
    handOver();
    const keyword = r.pick(['xor', 'xor', 'xor', 'and', 'or']);
    const decides = keyword !== 'and';
    const open = gateway(keyword, decides ? `${r.pick(NOUNS)} ok?` : 'Fork');
    const home = lane;
    const exits = [];
    const branches = r.chance(0.7) ? 2 : r.int(3, 4);
    for (let i = 0; i < branches; i++) {
      const label =
        decides && r.chance(0.8) ? ['yes', 'no', 'unclear', 'above limit'][i] : undefined;
      if (decides && i > 0 && r.chance(0.2)) {
        exits.push({ from: open, label });
        continue;
      }
      const part = sequence(r.int(1, 2), depth + 1);
      flow(open, part.in, label);
      if (part.out && decides && r.chance(0.15)) {
        flow(part.out, add('event', 'end', 'Stopped'));
      } else if (part.out) {
        exits.push({ from: part.out });
      }
      if (r.chance(0.5)) {
        lane = home;
      }
    }
    if (!exits.length) {
      return { in: open, out: undefined };
    }
    // Two skips of the same gateway would be one flow drawn twice.
    const skips = exits.filter((e) => e.from === open);
    const joined = [...exits.filter((e) => e.from !== open), ...skips.slice(0, 1)];
    const close = r.chance(0.75) ? gateway(keyword, '') : task();
    for (const e of joined) {
      flow(e.from, close, e.label);
    }
    return { in: open, out: close };
  };
  const repeat = (depth) => {
    const body = sequence(r.int(1, 2), depth + 1);
    if (!body.out) {
      return body;
    }
    const again = gateway('xor', 'Complete?');
    flow(body.out, again);
    if (r.chance(0.4)) {
      const rework = task();
      flow(again, rework, 'no');
      flow(rework, body.in);
    } else {
      flow(again, body.in, 'no');
    }
    return { in: body.in, out: again };
  };
  const wait = () => {
    handOver();
    const open = gateway('event-gateway', 'Wait');
    const close = r.chance(0.6) ? gateway('xor', '') : task();
    for (const qualifier of ['message', 'timer']) {
      handOver();
      const event = add('event', 'intermediate', qualifier === 'timer' ? '5 days' : 'Answer', {
        qualifier,
      });
      flow(open, event);
      flow(event, close);
    }
    return { in: open, out: close };
  };
  const subprocess = () => {
    handOver();
    const id = add('activity', 'subprocess', words());
    if (r.chance(0.6)) {
      const steps = [add('event', 'start', 'Begin', {}, id)];
      for (let i = r.int(1, 3); i > 0; i--) {
        steps.push(add('activity', 'task', words(), {}, id));
      }
      steps.push(add('event', 'end', 'Done', {}, id));
      for (let i = 1; i < steps.length; i++) {
        flow(steps[i - 1], steps[i]);
      }
    }
    return { in: id, out: id };
  };
  const single = () => {
    const id = task();
    return { in: id, out: id };
  };
  function block(depth) {
    const p = r.next();
    if (depth >= 3 || p < 0.5) {
      return single();
    }
    return p < 0.78 ? split(depth) : p < 0.88 ? repeat(depth) : p < 0.94 ? wait() : subprocess();
  }

  let last = add('event', 'start', 'Received', r.chance(0.4) ? { qualifier: 'message' } : {});
  while (count < target) {
    const part = block(0);
    flow(last, part.in);
    if (!part.out) {
      last = undefined;
      break;
    }
    last = part.out;
  }
  if (last) {
    handOver();
    flow(last, add('event', 'end', 'Completed'));
  }
  for (const exit of loose) {
    if (tasks.length && r.chance(0.5)) {
      flow(exit, r.pick(tasks));
    } else {
      flow(exit, add('event', 'end', 'Handled'));
    }
  }
  // Jumps that no block structure gives, as real processes have them.
  for (let i = r.chance(0.35) ? r.int(1, 2) : 0; i > 0 && tasks.length > 3; i--) {
    flow(r.pick(tasks), r.pick(tasks));
  }

  if (pooled && tasks.length && r.chance(0.7)) {
    for (let i = 1; i <= r.int(1, 2); i++) {
      const pool = container('pool', `partner${i}`, `Partner ${i}`).id;
      for (let n = r.int(1, 2); n > 0; n--) {
        const ends = r.chance(0.5) ? [r.pick(tasks), pool] : [pool, r.pick(tasks)];
        flows.push({ from: ends[0], to: ends[1], kind: 'message' });
      }
    }
  }
  for (let i = tasks.length && r.chance(0.3) ? r.int(1, 3) : 0; i > 0; i--) {
    const at = r.pick(tasks);
    const parent = [...contents].find(([, held]) => held.some((n) => n.id === at))[0];
    const [kind, keyword] = r.pick([
      ['data', 'data'],
      ['store', 'data-store'],
      ['annotation', 'note'],
    ]);
    const id = add(kind, keyword, r.pick(NOUNS), {}, parent);
    flows.push({ from: id, to: at, kind: 'association', directed: kind !== 'annotation' });
  }

  // Elements in the order their text has them: each container before what it holds.
  const nodes = [];
  const emit = (node) => {
    nodes.push(node);
    for (const held of [
      ...containers.filter((c) => c.parentId === node.id),
      ...(contents.get(node.id) ?? []),
    ]) {
      emit(held);
    }
  };
  for (const top of containers.filter((c) => !c.parentId)) {
    emit(top);
  }
  const seen = new Set();
  return {
    direction,
    nodes,
    flows: flows.filter((f) => {
      const key = `${f.from}>${f.to}>${f.kind}`;
      return f.from !== f.to && !seen.has(key) && seen.add(key);
    }),
  };
}
