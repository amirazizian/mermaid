/** Makes one small edit to a diagram, as an author would: the layout must survive every one. */
import { randomFrom } from './random.mjs';

const isStep = (n) => n.kind === 'activity' || n.kind === 'gateway';

export function mutate(model, seed) {
  const r = randomFrom(seed);
  const m = structuredClone(model);
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const fresh = () => {
    let i = m.nodes.length + 1;
    while (byId.has(`x${i}`)) {
      i++;
    }
    return `x${i}`;
  };
  const inFrame = (n) => {
    for (let p = byId.get(n.parentId); p; p = byId.get(p.parentId)) {
      if (p.keyword === 'subprocess') {
        return p.id;
      }
    }
  };
  const poolOf = (n) => {
    let top = n;
    while (byId.get(top.parentId)) {
      top = byId.get(top.parentId);
    }
    return top.kind === 'pool' ? top.id : undefined;
  };
  // Two elements a sequence flow may join.
  const joinable = (a, b) =>
    a !== b && inFrame(a) === inFrame(b) && poolOf(a) === poolOf(b) && b.keyword !== 'boundary';
  const steps = m.nodes.filter(isStep).filter((n) => n.subprocessKind !== 'event');
  const lanes = m.nodes.filter(
    (n) => n.kind === 'lane' && !m.nodes.some((c) => c.kind === 'lane' && c.parentId === n.id)
  );
  const insertAfter = (node, added) => {
    let at = m.nodes.indexOf(node) + 1;
    const inside = new Set([node.id]);
    while (at < m.nodes.length && inside.has(m.nodes[at].parentId)) {
      inside.add(m.nodes[at].id);
      at++;
    }
    m.nodes.splice(at, 0, added);
  };
  const newTask = (near) => {
    const task = {
      kind: 'activity',
      keyword: 'task',
      id: fresh(),
      label: 'Added step',
      parentId: near.parentId,
    };
    insertAfter(near, task);
    byId.set(task.id, task);
    return task;
  };
  const seq = (from, to, label) => ({
    from: from.id,
    to: to.id,
    kind: 'sequence',
    ...(label ? { label } : {}),
  });

  const edits = {
    branch() {
      const from = r.pick(steps);
      const to = r.pick(steps.filter((s) => joinable(from, s)));
      const task = newTask(from);
      m.flows.push(seq(from, task, 'other'), seq(task, to));
    },
    jump() {
      const from = r.pick(steps);
      m.flows.push(seq(from, r.pick(steps.filter((s) => joinable(from, s)))));
    },
    insert() {
      const flow = r.pick(m.flows.filter((f) => f.kind === 'sequence'));
      const task = newTask(
        byId.get(byId.get(flow.from).keyword === 'boundary' ? flow.to : flow.from)
      );
      const { to } = flow;
      flow.to = task.id;
      m.flows.push({ from: task.id, to, kind: 'sequence' });
    },
    move() {
      const node = r.pick(
        steps.filter((s) => !inFrame(s) && byId.get(s.parentId)?.kind === 'lane')
      );
      const lane = r.pick(
        lanes.filter((l) => l.id !== node.parentId && poolOf(l) === poolOf(node))
      );
      const held = new Set([node.id]);
      const moved = m.nodes.filter(
        (n) => held.has(n.id) || (held.has(n.parentId) && held.add(n.id))
      );
      m.nodes = m.nodes.filter((n) => !moved.includes(n));
      node.parentId = lane.id;
      m.nodes.splice(m.nodes.indexOf(lane) + 1, 0, ...moved);
    },
    lengthen() {
      const node = r.pick(m.nodes.filter((n) => n.label));
      node.label = `${node.label} with a much longer name than before`;
    },
    exception() {
      const host = r.pick(steps.filter((s) => s.kind === 'activity'));
      const to = r.pick(steps.filter((s) => joinable(host, s)));
      const event = {
        kind: 'event',
        keyword: 'boundary',
        qualifier: 'timer',
        id: fresh(),
        label: '2 days',
        parentId: host.id,
      };
      m.nodes.splice(m.nodes.indexOf(host) + 1, 0, event);
      m.flows.push(seq(event, to));
    },
    remove() {
      const flow = r.pick(m.flows);
      m.flows.splice(m.flows.indexOf(flow), 1);
    },
    turn() {
      m.direction = m.direction === 'TB' ? 'LR' : 'TB';
    },
  };
  const names = Object.keys(edits);
  // An edit the diagram has no place for throws on an empty choice; another is tried.
  for (let tries = 0; tries < 10; tries++) {
    const name = r.pick(names);
    const before = structuredClone({ nodes: m.nodes, flows: m.flows });
    try {
      edits[name]();
      return { model: m, edit: name };
    } catch {
      return tries < 9
        ? mutate({ ...model, ...before }, r.int(0, 2 ** 31))
        : { model, edit: 'none' };
    }
  }
}
