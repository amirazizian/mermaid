/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Reports how notes (text annotations) are drawn in generated diagrams: the diagrams with a defect
 * that involves a note, those defects by kind and how many of them can mislead, how many note
 * lines share a track with a flow, and how many notes face another element more than their own.
 *
 *   node scripts/bpmn-lab/note-report.mjs [--from 720000] [--count 400] [--bundle file]
 *     [--workers 4] [--direction LR|TB|BT|RL] [--short] [--out run.json] [--base run.json]
 *
 * `--direction` draws every diagram in that direction, `--short` cuts each note to five words.
 * `--out` keeps each diagram's result, and `--base` compares with one kept before: which
 * diagrams are newly bad, and how much larger they grew.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inParallel, openLab } from './browser.mjs';
import { generateDocument } from './document.mjs';
import { MISLEADING } from './measure.mjs';
import { domIds, loadParser, write } from './model.mjs';

/** Defects of a whole diagram's look, not of one line: left out of the counts. */
const SOFT = new Set(['crossing', 'bends', 'sharedTrunk']);
/** How many words a note keeps with `--short`. */
const SHORT_WORDS = 5;
/** How far past its bracket a note is taken to point, and how much of it another element is to fill. */
const FACING_REACH = 40;
const FACING_OVERLAP = 24;
const FACING_MARGIN = 8;
/** A shape this large is a frame round others, not an element a note could be taken for. */
const FRAME_SIZE = 600;

/**
 * Runs in the page: the drawn body of every shape, with its outline and a note's face, the size
 * of the drawing, and the time the note pass took when the bundle counts it.
 */
function probe() {
  const svg = document.querySelector('#c svg');
  const BODY =
    'circle.bpmn-event-ring, rect.bpmn-activity-rect, polygon.bpmn-gateway-diamond, .bpmn-data-page, .bpmn-store-body, .bpmn-store-rings, .bpmn-annotation-bracket, .bpmn-frame-outline';
  const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const shapes = [];
  for (const node of svg.querySelectorAll('g.node')) {
    const marks = [...node.querySelectorAll(BODY)].filter((m) => m.closest('g.node') === node);
    if (!marks.length) {
      continue;
    }
    const rects = marks.map((m) => box(m.getBoundingClientRect()));
    const note = marks.some((m) => m.matches('.bpmn-annotation-bracket'));
    shapes.push({
      id: node.getAttribute('id')?.replace(/^[^-]+-/, '') ?? '?',
      b: {
        l: Math.min(...rects.map((r) => r.l)),
        t: Math.min(...rects.map((r) => r.t)),
        r: Math.max(...rects.map((r) => r.r)),
        b: Math.max(...rects.map((r) => r.b)),
      },
      note,
      face: node.querySelector('.bpmn-annotation-body')?.dataset.face,
      whole: note ? box(node.getBoundingClientRect()) : undefined,
    });
  }
  const size = svg.getBoundingClientRect();
  const passMs = globalThis.__notePassMs;
  globalThis.__notePassMs = 0;
  return { shapes, width: size.width, height: size.height, passMs };
}

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * Whether a note's bracket faces another element more than its own: the strip past the bracket
 * holds more of the other element than of the host.
 */
function facesAnother(note, host, shapes) {
  const N = note.whole;
  const strip =
    note.face === 'right'
      ? { l: N.r, r: N.r + FACING_REACH, t: N.t, b: N.b }
      : { l: N.l - FACING_REACH, r: N.l, t: N.t, b: N.b };
  const held = (S) =>
    overlap(strip.l, strip.r, S.l, S.r) > 0 ? overlap(strip.t, strip.b, S.t, S.b) : 0;
  const own = held(host.b);
  return shapes.some((s) => {
    const S = s.b;
    if (s.note || s === host || S.r - S.l > FRAME_SIZE || S.b - S.t > FRAME_SIZE) {
      return false;
    }
    if (S.l <= N.l && S.r >= N.r && S.t <= N.t && S.b >= N.b) {
      return false;
    }
    const o = held(S);
    return o >= FACING_OVERLAP && o > own + FACING_MARGIN;
  });
}

/** One diagram's result: its defects sorted by what they are about, and how its notes face. */
function judge(seed, model, result) {
  const kindOf = new Map(model.nodes.map((n) => [n.id, n.kind]));
  const isNote = (id) => kindOf.get(id) === 'annotation';
  const isData = (id) => /^(data|store)/.test(kindOf.get(id) ?? '');
  const row = { seed, note: [], other: [], trunk: 0, facing: 0 };
  if (result.error) {
    return { ...row, error: result.error };
  }
  for (const issue of result.issues) {
    const flows = issue.flows.map((i) => model.flows[i]).filter(Boolean);
    const noteFlow = flows.some((f) => isNote(f.from) || isNote(f.to));
    if (SOFT.has(issue.kind)) {
      row.trunk += Number(issue.kind === 'sharedTrunk' && noteFlow);
      continue;
    }
    const about =
      issue.shapes.some(isNote) ||
      noteFlow ||
      [...issue.what.matchAll(/caption of (\S+)/g)].some((m) => isNote(m[1]));
    if (about) {
      row.note.push(`${issue.kind} ${issue.what}`);
    } else {
      const atData = issue.shapes.some(isData) || flows.some((f) => isData(f.from) || isData(f.to));
      row.other.push(`${issue.kind}${atData ? ' (data)' : ''} ${issue.what}`);
    }
  }
  const { domId } = domIds(model);
  const { shapes, width, height, passMs } = result.probed;
  const byId = new Map(shapes.map((s) => [s.id, s]));
  for (const flow of model.flows) {
    const [noteId, hostId] = isNote(flow.from) ? [flow.from, flow.to] : [flow.to, flow.from];
    const note = byId.get(domId(noteId));
    const host = byId.get(domId(hostId));
    if (isNote(noteId) && !isNote(hostId) && note?.whole && host) {
      row.facing += Number(facesAnother(note, host, shapes));
    }
  }
  return { ...row, area: width * height, ms: result.ms, passMs };
}

const count = (rows, f) => rows.reduce((sum, row) => sum + f(row), 0);
const kindOfIssue = (text) => text.split(' ')[0];

const { values: v } = parseArgs({
  options: {
    from: { type: 'string', default: '720000' },
    count: { type: 'string', default: '400' },
    bundle: { type: 'string' },
    workers: { type: 'string', default: '4' },
    direction: { type: 'string' },
    short: { type: 'boolean', default: false },
    out: { type: 'string' },
    base: { type: 'string' },
  },
});
if (v.direction && !['LR', 'TB', 'BT', 'RL'].includes(v.direction)) {
  throw new Error(`--direction is LR, TB, BT or RL, not ${v.direction}`);
}

await loadParser();
const models = [];
for (let seed = Number(v.from); seed < Number(v.from) + Number(v.count); seed++) {
  const model = generateDocument(seed);
  if (!model.nodes.some((n) => n.kind === 'annotation')) {
    continue;
  }
  if (v.direction) {
    model.direction = v.direction;
  }
  if (v.short) {
    for (const node of model.nodes) {
      if (node.kind === 'annotation' && node.label) {
        node.label = node.label.split(/\s+/).slice(0, SHORT_WORDS).join(' ');
      }
    }
  }
  models.push({ seed, model });
}
const workers = Number(v.workers);
const lab = await openLab(workers, v.bundle ? { bundle: path.resolve(v.bundle) } : {});
const results = await inParallel(models, workers, ({ model }) =>
  lab.check(write(model), model, probe)
);
await lab.close();
const rows = models.map(({ seed, model }, i) => judge(seed, model, results[i]));
if (v.out) {
  writeFileSync(v.out, JSON.stringify(rows));
}

const drawn = rows.filter((r) => !r.error);
const tally = (lists) => {
  const kinds = new Map();
  for (const issue of lists.flat()) {
    kinds.set(kindOfIssue(issue), (kinds.get(kindOfIssue(issue)) ?? 0) + 1);
  }
  return [...kinds]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
};
const misleading = count(
  drawn,
  (r) => r.note.filter((i) => MISLEADING.includes(kindOfIssue(i))).length
);
console.log(
  `${rows.length} diagrams with notes, ${rows.length - drawn.length} not drawn; ` +
    `${drawn.filter((r) => r.note.length).length} have a defect that involves a note`
);
console.log(
  `note defects ${count(drawn, (r) => r.note.length)} (misleading ${misleading}): ` +
    tally(drawn.map((r) => r.note))
);
console.log(
  `note lines sharing a track with a flow ${count(drawn, (r) => r.trunk)}; ` +
    `notes facing another element ${count(drawn, (r) => r.facing)}; ` +
    `other defects ${count(drawn, (r) => r.other.length)}`
);
console.log(`other defects by kind: ${tally(drawn.map((r) => r.other))}`);
const passMs = count(drawn, (r) => r.passMs ?? 0);
const layoutMs = count(drawn, (r) => r.ms ?? 0);
console.log(
  `drawing ${Math.round(layoutMs)} ms` +
    (passMs
      ? `, note pass ${Math.round(passMs)} ms (${((100 * passMs) / layoutMs).toFixed(2)}%)`
      : '')
);
if (v.base) {
  const before = new Map(JSON.parse(readFileSync(v.base, 'utf8')).map((r) => [r.seed, r]));
  const pairs = drawn.map((r) => [before.get(r.seed), r]).filter(([b]) => b && !b.error);
  const newlyBad = pairs.filter(([b, r]) => !b.note.length && r.note.length).map(([, r]) => r.seed);
  const fixed = pairs.filter(([b, r]) => b.note.length && !r.note.length).length;
  const growth = pairs
    .map(([b, r]) => ({ seed: r.seed, ratio: r.area / b.area }))
    .sort((a, b) => b.ratio - a.ratio);
  console.log(
    `against ${v.base}: fixed ${fixed}, newly bad ${newlyBad.length} [${newlyBad.join(' ')}]`
  );
  console.log(
    `area: largest growth ${growth[0]?.ratio.toFixed(2)} (${growth[0]?.seed}), ` +
      `grew over 10% ${growth.filter((g) => g.ratio > 1.1).length}, over 40% ${growth.filter((g) => g.ratio > 1.4).length}; ` +
      `total ${(count(drawn, (r) => r.area) / count(pairs, ([b]) => b.area)).toFixed(3)}`
  );
}
