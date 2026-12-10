/**
 * Makes random diagrams in the style of process documentation: several flows in one pool, each
 * from its own message or timer, mostly without lanes; long technical names; long notes; data
 * stores several steps write to; and messages from other systems with long labels. The style is
 * that of the diagrams bpmn-triage.mjs was first run on, where most defects were at notes, data
 * stores and messages, which `generate` makes few of.
 */
import { randomFrom } from './random.mjs';

const WORDS = [
  'claim',
  'policy',
  'the',
  'is',
  'and',
  'with',
  'customer',
  'payment',
  'of',
  'validated',
];
const PARTS = ['Claim', 'Policy', 'Service', 'Handler', 'Created', 'Updated', 'Event', 'Payment'];

export function generateDocument(seed, { max = 40 } = {}) {
  const r = randomFrom(seed ^ 0x5bd1e995);
  const text = (low, high) =>
    Array.from({ length: r.int(low, high) }, () =>
      r.chance(0.12) ? name(2, 4) : r.pick(WORDS)
    ).join(' ');
  const name = (low, high) =>
    Array.from({ length: r.int(low, high) }, () => r.pick(PARTS)).join('');
  const label = () => (r.chance(0.35) ? `${text(1, 2)} ${name(2, 5)}` : text(2, 7));

  const nodes = [];
  const flows = [];
  let made = 0;
  const add = (kind, keyword, parentId, text, extra = {}) => {
    const node = { kind, keyword, id: `n${++made}`, label: text, parentId, ...extra };
    nodes.push(node);
    return node.id;
  };
  const flow = (from, to, kind = 'sequence', extra = {}) =>
    flows.push({ from, to, kind, ...extra });

  const direction = r.chance(0.6) ? 'LR' : 'TB';
  const pooled = r.chance(0.75);
  const hasLanes = r.chance(0.3);
  const pool = pooled ? add('pool', 'pool', undefined, label()) : undefined;
  const starts = [];
  const steps = [];
  const gateways = [];
  const target = r.int(5, max);
  const laneCount = hasLanes ? r.int(2, 3) : 1;
  for (let l = 0; l < laneCount; l++) {
    const home = hasLanes ? add('lane', 'lane', pool, text(1, 3)) : pool;
    const own = [];
    const step = () => {
      const id = add('activity', 'task', home, label(), {
        ...(r.chance(0.5) ? { qualifier: r.pick(['service', 'user', 'send', 'script']) } : {}),
      });
      steps.push(id);
      own.push(id);
      return id;
    };
    const end = () =>
      add(
        'event',
        'end',
        home,
        label(),
        r.chance(0.35) ? { qualifier: r.pick(['error', 'message']) } : {}
      );
    for (let chains = r.int(1, 3); chains > 0 && nodes.length < target; chains--) {
      const trigger = r.pick(['message', 'message', 'timer']);
      const start = add('event', 'start', home, label(), { qualifier: trigger });
      if (trigger === 'message') {
        starts.push(start);
      }
      let last = start;
      for (let length = r.int(1, 7); length > 0; length--) {
        if (r.chance(0.35)) {
          const gateway = add('gateway', r.pick(['xor', 'xor', 'or']), home, text(2, 7));
          gateways.push(gateway);
          flow(last, gateway);
          const branches = r.chance(0.75) ? 1 : r.int(2, 4);
          for (let b = 0; b < branches; b++) {
            const side = r.chance(0.5) ? end() : step();
            flow(
              gateway,
              side,
              'sequence',
              r.chance(0.7) ? { label: r.chance(0.7) ? 'no' : text(2, 4) } : {}
            );
            if (r.chance(0.3) && own.includes(side) && own.length > 1) {
              flow(side, r.pick(own.filter((id) => id !== side)));
            }
          }
          last = gateway;
        } else {
          const id = step();
          flow(last, id, 'sequence', gateways.includes(last) ? { label: 'yes' } : {});
          last = id;
        }
      }
      flow(last, end());
    }
  }
  if (hasLanes && steps.length > 2) {
    flow(r.pick(steps), r.pick(steps));
  }

  const inParent = (id) => nodes.find((n) => n.id === id).parentId;
  if (steps.length) {
    for (let i = r.int(0, 2); i > 0; i--) {
      const users = new Set(Array.from({ length: r.int(1, 4) }, () => r.pick(steps)));
      const store = add('store', 'data-store', inParent([...users][0]), label());
      for (const user of users) {
        flow(...(r.chance(0.75) ? [user, store] : [store, user]), 'association', {
          directed: true,
        });
      }
    }
  }
  for (let i = r.int(0, 3); i > 0; i--) {
    const at = r.pick([
      ...steps,
      ...gateways,
      ...starts,
      ...gateways,
      ...nodes.map((n) => n.id).slice(-1),
    ]);
    const host = nodes.find((n) => n.id === at);
    if (host.kind === 'annotation' || host.kind === 'store' || host.kind === 'pool') {
      continue;
    }
    const note = add('annotation', 'note', host.parentId, text(5, 55));
    flow(note, at, 'association', { directed: false });
  }
  if (pooled) {
    for (let i = r.int(0, 4); i > 0; i--) {
      const other = add('pool', 'pool', undefined, label());
      for (let n = r.int(1, 2); n > 0; n--) {
        const inward = starts.length && (r.chance(0.6) || !steps.length);
        if (!inward && !steps.length) {
          continue;
        }
        const [from, to] = inward ? [other, r.pick(starts)] : [r.pick(steps), other];
        flow(from, to, 'message', r.chance(0.6) ? { label: label(), message: 'initiating' } : {});
      }
    }
  }

  // Elements in the order their text has them: each container before what it holds.
  const ordered = [];
  const emit = (parentId) => {
    for (const node of nodes.filter((n) => n.parentId === parentId)) {
      ordered.push(node);
      emit(node.id);
    }
  };
  emit(undefined);
  const seen = new Set();
  return {
    direction,
    nodes: ordered,
    flows: flows.filter((f) => {
      const key = `${f.from}>${f.to}>${f.kind}`;
      return f.from !== f.to && !seen.has(key) && seen.add(key);
    }),
  };
}
