/** Makes a diagram smaller for as long as a property of it holds (delta debugging). */

const without = (model, ids) => {
  const gone = new Set(ids);
  for (const n of model.nodes) {
    if (gone.has(n.parentId)) {
      gone.add(n.id);
    }
  }
  const nodes = model.nodes
    .filter((n) => !gone.has(n.id))
    .map((n) =>
      n.members ? { ...n, members: n.members.filter((member) => !gone.has(member)) } : n
    )
    .filter((n) => !n.members || n.members.length);
  return {
    ...model,
    nodes,
    flows: model.flows.filter((f) => !gone.has(f.from) && !gone.has(f.to)),
  };
};

/** Takes a step out and joins what came before it to what comes after. */
const bypass = (model, id) => {
  const into = model.flows.filter((f) => f.to === id && f.kind === 'sequence');
  const out = model.flows.filter((f) => f.from === id && f.kind === 'sequence');
  if (!into.length || !out.length || into.length * out.length > 4) {
    return undefined;
  }
  const { nodes, flows } = without(model, [id]);
  const known = new Set(flows.map((f) => `${f.from}>${f.to}`));
  const joined = into
    .flatMap((a) => out.map((b) => ({ ...a, to: b.to })))
    .filter(
      (f) => f.from !== f.to && f.from !== id && f.to !== id && !known.has(`${f.from}>${f.to}`)
    );
  return { ...model, nodes, flows: [...flows, ...joined] };
};

/** Takes a pool, lane, group or frame away and leaves what it held. */
const unwrap = (model, id) => {
  const node = model.nodes.find((n) => n.id === id);
  return {
    ...model,
    nodes: model.nodes
      .filter((n) => n.id !== id)
      .map((n) => (n.parentId === id ? { ...n, parentId: node.parentId } : n)),
    flows: model.flows.filter((f) => f.from !== id && f.to !== id),
  };
};

const PLAIN_NODE = ['loop', 'adHoc', 'compensation', 'callsProcess', 'state', 'multiple'];
const MORE_NODE = ['subprocessKind', 'instantiate', 'nonInterrupting', 'unmarked'];

/**
 * The model cut down to what lies within a number of flows of `ids`, for each number from none up
 * to where nothing is left out. What holds an element, and what it sits on, comes along with it.
 */
export function* surroundings(model, ids) {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const kept = new Set();
  const keep = (id) => {
    for (let n = byId.get(id); n && !kept.has(n.id); n = byId.get(n.parentId)) {
      kept.add(n.id);
    }
  };
  ids.forEach(keep);
  let before = 0;
  while (kept.size > before && kept.size < model.nodes.length) {
    before = kept.size;
    const gone = model.nodes.filter((n) => !kept.has(n.id)).map((n) => n.id);
    yield without(model, gone);
    // A pool or lane is an end of few flows and the holder of many: only the former counts.
    for (const { from, to } of model.flows.filter((f) => kept.has(f.from) || kept.has(f.to))) {
      keep(from);
      keep(to);
    }
  }
}

/**
 * Returns the smallest model found for which `holds(model)` resolves to true, and the number of
 * attempts, of which none starts after the time `until`. `holds` is given candidates that may be invalid and must answer false for those.
 */
export async function shrink(start, holds, { budget = 400, until = Infinity } = {}) {
  let best = start;
  let spent = 0;
  const isOver = () => spent >= budget || Date.now() >= until;
  const attempt = async (candidate) => {
    if (!candidate || isOver()) {
      return false;
    }
    spent++;
    if (await holds(candidate)) {
      best = candidate;
      return true;
    }
    return false;
  };
  // Drops runs of items, long ones first.
  const drop = async (list, take) => {
    let changed = false;
    for (let size = Math.ceil(list().length / 2); size >= 1; size = Math.floor(size / 2)) {
      for (let at = list().length - size; at > -size; at -= size) {
        const chunk = list().slice(Math.max(0, at), at + size);
        if (chunk.length && (await attempt(take(chunk)))) {
          changed = true;
        }
      }
    }
    return changed;
  };
  let changed = true;
  while (changed && !isOver()) {
    changed = false;
    changed =
      (await drop(
        () => best.nodes.map((n) => n.id),
        (ids) => without(best, ids)
      )) || changed;
    changed =
      (await drop(
        () => best.flows,
        (flows) => ({ ...best, flows: best.flows.filter((f) => !flows.includes(f)) })
      )) || changed;
    for (const { id, kind, keyword } of [...best.nodes]) {
      if (!best.nodes.some((n) => n.id === id)) {
        continue;
      }
      const holder = ['pool', 'lane', 'group'].includes(kind) || keyword === 'subprocess';
      if (holder && best.nodes.some((n) => n.parentId === id)) {
        changed = (await attempt(unwrap(best, id))) || changed;
      } else if (!holder) {
        changed = (await attempt(bypass(best, id))) || changed;
      }
    }
  }
  // What is left is the structure; now its details, all at once or one at a time.
  const plain = (model, keys) => ({
    ...model,
    nodes: model.nodes.map((n) =>
      Object.fromEntries(Object.entries(n).filter(([k]) => !keys.includes(k)))
    ),
  });
  await attempt(plain(best, PLAIN_NODE));
  for (const key of [...PLAIN_NODE, ...MORE_NODE]) {
    if (best.nodes.some((n) => n[key])) {
      await attempt(plain(best, [key]));
    }
  }
  if (best.nodes.some((n) => n.kind === 'activity' && n.qualifier)) {
    await attempt({
      ...best,
      nodes: best.nodes.map((n) => (n.kind === 'activity' ? { ...n, qualifier: undefined } : n)),
    });
  }
  if (best.flows.some((f) => f.label || f.condition || f.message || f.isDefault)) {
    await attempt({
      ...best,
      flows: best.flows.map(({ from, to, kind, directed }) => ({ from, to, kind, directed })),
    });
  }
  const short = (n) => ({ ...n, label: n.label ? n.label.slice(0, 1) : n.label });
  if (!(await attempt({ ...best, nodes: best.nodes.map(short) }))) {
    for (const { id, label } of best.nodes) {
      if ((label ?? '').length > 1) {
        await attempt({ ...best, nodes: best.nodes.map((n) => (n.id === id ? short(n) : n)) });
      }
    }
  }
  return { model: best, spent };
}
