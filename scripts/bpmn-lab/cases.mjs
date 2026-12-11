/** Finds the defects of a diagram, and turns one into a small case that shows it. */
import { parse, write } from './model.mjs';
import { MISLEADING, UNREADABLE } from './measure.mjs';
import { shrink, surroundings } from './shrink.mjs';

export const HARD = [...MISLEADING, ...UNREADABLE];

/** Names a defect by what it is about, so it can be found again in a smaller diagram. */
export const keyOf = (issue, model) =>
  [
    issue.kind,
    ...issue.flows
      .map((i) => model.flows[i])
      .map((f) => (f ? `${f.from}>${f.to}>${f.kind}` : '?'))
      .sort(),
    ...[...issue.shapes].sort(),
  ].join('|');

/** Draws a model and returns its hard defects, each with its `key`, or the error it gives. */
export async function inspect(lab, model, kinds = HARD) {
  const text = write(model);
  const { issues, error } = await lab.check(text, model);
  if (error) {
    return { text, error, failure: failureOf(error), defects: [] };
  }
  const defects = issues
    .filter((i) => kinds.includes(i.kind))
    .map((i) => ({ ...i, key: keyOf(i, model) }));
  return { text, defects };
}

const failureOf = (error) =>
  error.startsWith('timeout')
    ? 'timeout'
    : /^BPMN error|Parse error/.test(error)
      ? 'refused'
      : 'crash';

/** Whether the parser takes a model as written. */
export const isValid = (model) => {
  try {
    parse(write(model));
    return model.nodes.length > 0;
  } catch {
    return false;
  }
};

/**
 * Whether every element that can be in a lane is in one, where its pool (or the diagram) has
 * lanes. A diagram that is not so is drawn, but is not how one is written.
 */
export const isTidy = (model) => {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const divided = new Set(model.nodes.filter((n) => n.kind === 'lane').map((n) => n.parentId));
  const pools = model.nodes.some((n) => n.kind === 'pool');
  return model.nodes.every((n) => {
    if (n.kind === 'pool' || n.kind === 'lane' || n.members) {
      return true;
    }
    const parent = byId.get(n.parentId);
    return parent ? !divided.has(parent.id) : !pools && !divided.has(undefined);
  });
};

/** Whether a smaller version of `model` is one and has the defect, or fails to draw as it does. */
const stillHas = (lab, model, { key, kind, failure }) => {
  const tidy = isTidy(model);
  return async (candidate) => {
    if (!isValid(candidate) || (tidy && !isTidy(candidate))) {
      return false;
    }
    const found = await inspect(lab, candidate, kind ? [kind] : HARD);
    return failure ? found.failure === failure : found.defects.some((d) => d.key === key);
  };
};

/** Shrinks a model for as long as it has the defect named `key`, or fails to draw as `failure`. */
export const shrinkTo = (lab, model, defect, limits) =>
  shrink(model, stillHas(lab, model, defect), limits);

/**
 * The surroundings of a defect that still show it, the least first. Drawing takes a hundred times
 * as long for a large diagram as for a small one, so this comes before taking out single elements.
 */
export async function* cutsTo(lab, model, defect, { until = Infinity } = {}) {
  const ends = (defect.flows ?? []).map((i) => model.flows[i]).flatMap((f) => [f.from, f.to]);
  const holds = stillHas(lab, model, defect);
  for (const part of surroundings(model, [...ends, ...(defect.shapes ?? [])])) {
    if (Date.now() >= until) {
      return;
    }
    if (await holds(part)) {
      yield part;
    }
  }
}

/** The defect as it is named in a version of the model with fewer flows. */
export const within = (defect, model, part) => ({
  ...defect,
  flows: defect.flows.map((i) => {
    const f = model.flows[i];
    return part.flows.findIndex((g) => g.from === f.from && g.to === f.to && g.kind === f.kind);
  }),
});

/**
 * A rough description of a defect, the same for cases that are likely one bug: what the flows
 * join, whether they change lane, and what they run into.
 */
export function familyOf(defect, model) {
  const at = new Map(model.nodes.map((n, i) => [n.id, i]));
  const node = (id) => model.nodes[at.get(id)];
  const laneOf = (id) => {
    let n = node(id);
    while (n && n.kind !== 'lane' && n.kind !== 'pool') {
      n = node(n.parentId);
    }
    return n ? at.get(n.id) : -1;
  };
  const flows = defect.flows
    .map((i) => model.flows[i])
    .filter(Boolean)
    .map((f) => {
      const hop = laneOf(f.to) - laneOf(f.from);
      const side = hop === 0 ? 'same lane' : hop > 0 ? 'to a later lane' : 'to an earlier lane';
      return `${node(f.from)?.keyword} to ${node(f.to)?.keyword} (${f.kind}, ${side})`;
    })
    .sort();
  const shapes = defect.shapes.map((id) => node(id)?.keyword ?? '?').sort();
  return [
    `${defect.kind} ${model.direction}`,
    flows.join(' + '),
    shapes.length ? `at ${shapes.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(': ');
}

/** A table of how often each kind was found. */
export function countTable(rows) {
  const lines = ['| Defect | Severity | Diagrams | Times |', '| --- | --- | ---: | ---: |'];
  for (const kind of [...HARD, 'crash', 'timeout', 'refused']) {
    const diagrams = rows.filter(
      (r) => r.failure === kind || r.defects.some((d) => d.kind === kind)
    );
    if (diagrams.length) {
      const times = diagrams.reduce(
        (sum, r) =>
          sum + (r.failure === kind ? 1 : r.defects.filter((d) => d.kind === kind).length),
        0
      );
      const severity = MISLEADING.includes(kind)
        ? 'misleading'
        : UNREADABLE.includes(kind)
          ? 'hard to read'
          : 'not drawn';
      lines.push(`| ${kind} | ${severity} | ${diagrams.length} | ${times} |`);
    }
  }
  return lines.join('\n');
}
