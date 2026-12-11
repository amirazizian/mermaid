/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Reports how the texts written outside their element are drawn in generated diagrams: captions
 * of events, gateways, data objects and data stores, labels of flows and messages, and notes.
 * Each defect that hides such a text is counted by the kind of text and by why no clean place
 * was taken: none was free beside the shape or along the line, one was free but not taken, the
 * text was moved off its place by the drawing step, or a note's line was drawn over it later.
 * It also counts the defects that can mislead, the size of each drawing and how long it took.
 *
 *   node scripts/bpmn-lab/text-report.mjs [--from 720000] [--count 400] [--style document|process]
 *     [--bundle file] [--workers 4] [--direction LR|TB|BT|RL] [--out run.json] [--base run.json]
 *
 * `--out` keeps each diagram's result, and `--base` compares with one kept before: the totals
 * side by side, the diagrams newly misleading, and how much larger they grew.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inParallel, openLab } from './browser.mjs';
import { generateDocument } from './document.mjs';
import { generate } from './generate.mjs';
import { KINDS, MISLEADING, UNREADABLE } from './measure.mjs';
import { domIds, loadParser, write } from './model.mjs';

/** Defects counted on their own in the gates, besides the ones that hide a text or mislead. */
const WATCHED = ['aroundOwnEnd', 'detour', 'crossing', 'hugsShape'];

/**
 * Runs in the page: each text drawn outside its element, whether it is moved off its place by
 * the drawing step, the lines through it, and whether a free place was there to be taken: beside
 * its shape for a caption, along its own line for a label. Also the size of the drawing.
 */
function probe() {
  const svg = document.querySelector('#c svg');
  const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const idOf = (el) => el.getAttribute('id')?.replace(/^[^-]+-/, '') ?? '?';
  const overlap = (a, b, min = 0) =>
    Math.min(a.r, b.r) - Math.max(a.l, b.l) > min && Math.min(a.b, b.b) - Math.max(a.t, b.t) > min;
  const holds = (outer, inner) =>
    inner.l >= outer.l && inner.r <= outer.r && inner.t >= outer.t && inner.b <= outer.b;
  const at = (x, y, w, h) => ({ l: x - w / 2, r: x + w / 2, t: y - h / 2, b: y + h / 2 });
  const BODY =
    'circle.bpmn-event-ring, rect.bpmn-activity-rect, polygon.bpmn-gateway-diamond, .bpmn-data-page, .bpmn-store-body, .bpmn-store-rings, .bpmn-annotation-bracket';
  const shapes = [];
  for (const node of svg.querySelectorAll('g.node')) {
    const marks = [...node.querySelectorAll(BODY)].filter((m) => m.closest('g.node') === node);
    if (marks.length) {
      const rects = marks.map((m) => box(m.getBoundingClientRect()));
      shapes.push({
        node,
        b: {
          l: Math.min(...rects.map((r) => r.l)),
          t: Math.min(...rects.map((r) => r.t)),
          r: Math.max(...rects.map((r) => r.r)),
          b: Math.max(...rects.map((r) => r.b)),
        },
      });
    }
  }
  const textBox = (el) => {
    const inner = el.querySelector('foreignObject div span, foreignObject div, text') ?? el;
    const r = inner.getBoundingClientRect();
    return r.width > 1 && r.height > 1 ? box(r) : undefined;
  };
  const lines = [];
  for (const path of svg.querySelectorAll('path[data-id^="bpmn-edge-"]')) {
    const length = path.getTotalLength();
    const ctm = path.getScreenCTM();
    if (!ctm || !(length > 0)) {
      continue;
    }
    const pts = [];
    for (let s = 0; s <= length; s += 2) {
      const p = path.getPointAtLength(s).matrixTransform(ctm);
      pts.push({ x: p.x, y: p.y });
    }
    lines.push({ id: path.getAttribute('data-id'), pts });
  }
  const lanes = [...svg.querySelectorAll('g.cluster rect.swimlane-body, g.cluster rect.pool-body')]
    .map((r) => box(r.getBoundingClientRect()))
    .filter((b) => b.r - b.l > 1);
  const texts = [];
  for (const node of svg.querySelectorAll(
    'g.node.bpmn-event, g.node.bpmn-gateway, g.node.bpmn-data-object, g.node.bpmn-data-store'
  )) {
    const label = node.querySelector(':scope > g.label');
    const b = label?.textContent.trim() ? textBox(label) : undefined;
    const shape = shapes.find((s) => s.node === node);
    if (b && shape) {
      texts.push({ kind: 'caption', owner: idOf(node), b, shape: shape.b, label });
    }
  }
  for (const label of svg.querySelectorAll('g.edgeLabel')) {
    const b = label.textContent.trim() ? textBox(label) : undefined;
    const m = /(bpmn-edge-\d+)$/.exec(label.id ?? '');
    if (b && m) {
      texts.push({ kind: 'flowLabel', owner: m[1], b, label });
    }
  }
  for (const node of svg.querySelectorAll('g.node')) {
    const label = node.querySelector(':scope > g.label');
    const b = label?.textContent.trim() ? textBox(label) : undefined;
    if (b && !texts.some((t) => t.label === label)) {
      texts.push({ kind: 'inside', owner: idOf(node), b, label });
    }
  }
  const envelopes = [...svg.querySelectorAll('g.bpmn-envelope')].map((e) => ({
    flow: e.getAttribute('data-flow'),
    b: box(e.getBoundingClientRect()),
  }));
  const crossing = (b, skip) =>
    lines
      .filter(
        (l) => l.id !== skip && l.pts.some((p) => p.x > b.l && p.x < b.r && p.y > b.t && p.y < b.b)
      )
      .map((l) => l.id);
  const isFree = (b, self, ownLine) => {
    const lane = lanes
      .filter((l) => overlap(l, self.b))
      .sort((x, y) => (x.r - x.l) * (x.b - x.t) - (y.r - y.l) * (y.b - y.t))[0];
    return (
      (!lane || holds(lane, b)) &&
      !lines.some(
        (l) =>
          l.id !== ownLine &&
          l.pts.some((p) => p.x > b.l - 2 && p.x < b.r + 2 && p.y > b.t - 2 && p.y < b.b + 2)
      ) &&
      !shapes.some((s) => overlap(s.b, b, 1)) &&
      !texts.some((t) => t !== self && overlap(t.b, b, 1))
    );
  };
  const out = [];
  for (const t of texts) {
    if (t.kind === 'inside') {
      continue;
    }
    const w = t.b.r - t.b.l;
    const h = t.b.b - t.b.t;
    const crossedBy = crossing(
      { l: t.b.l + 1, r: t.b.r - 1, t: t.b.t + 1, b: t.b.b - 1 },
      t.kind === 'flowLabel' ? t.owner : undefined
    );
    let free = false;
    if (crossedBy.length && t.kind === 'caption') {
      const s = t.shape;
      const cx = (s.l + s.r) / 2;
      const cy = (s.t + s.b) / 2;
      const xs = [cx, s.r + 6 + w / 2, s.l - 6 - w / 2];
      const ys = [cy, s.b + 6 + h / 2, s.t - 6 - h / 2];
      for (const x of xs) {
        for (const y of ys) {
          if ((x !== cx || y !== cy) && isFree(at(x, y, w, h), t)) {
            free = true;
          }
        }
      }
    } else if (crossedBy.length) {
      const own = lines.find((l) => l.id === t.owner);
      free = (own?.pts ?? []).some((p, i) => i % 2 === 0 && isFree(at(p.x, p.y, w, h), t, t.owner));
    }
    const envelope = envelopes.find((e) => e.flow === t.owner);
    out.push({
      kind: t.kind,
      owner: t.owner,
      crossedBy,
      free,
      moved: t.label.hasAttribute('data-caption-place'),
      besideEnvelope:
        Boolean(envelope) &&
        Math.max(
          envelope.b.l - t.b.r,
          t.b.l - envelope.b.r,
          envelope.b.t - t.b.b,
          t.b.t - envelope.b.b
        ) < 8,
    });
  }
  const size = svg.getBoundingClientRect();
  return { texts: out, width: size.width, height: size.height };
}

/** The kind of a text, by what it belongs to: `caption of n3` or `flowLabel of bpmn-edge-4`. */
function textKindOf(model, names, text) {
  const [kind, owner] = text;
  if (kind === 'flowLabel') {
    const flow = model.flows[Number(owner.slice('bpmn-edge-'.length))];
    return flow?.kind === 'message'
      ? 'message label'
      : flow?.kind === 'sequence'
        ? 'flow label'
        : 'association label';
  }
  if (kind === 'title') {
    return 'title';
  }
  const node = model.nodes.find((n) => n.id === (names.get(owner) ?? owner));
  const k = node?.kind;
  return k === 'event' || k === 'gateway'
    ? `caption of ${k}`
    : k === 'data' || k === 'store'
      ? 'caption of data'
      : k === 'annotation'
        ? 'note'
        : 'name inside';
}

/** Each defect that hides a text, as the kind of text and why it was not placed clean. */
function textDefects(model, issues, probed) {
  const { domId } = domIds(model);
  const names = new Map(model.nodes.map((n) => [domId(n.id), n.id]));
  const isNoteLine = (flowId) => {
    const flow = model.flows[Number(flowId.slice('bpmn-edge-'.length))];
    const kindOf = (id) => model.nodes.find((n) => n.id === id)?.kind;
    return flow && (kindOf(flow.from) === 'annotation' || kindOf(flow.to) === 'annotation');
  };
  const out = [];
  for (const issue of issues) {
    if (!UNREADABLE.includes(issue.kind)) {
      continue;
    }
    const about = [...issue.what.matchAll(/(caption|flowLabel|title) of (\S+)/g)].map((m) => [
      m[1],
      m[2],
    ]);
    if (issue.kind === 'labelAway' || issue.kind === 'envelopeOnLine') {
      const flowId = /(bpmn-edge-\d+)/.exec(issue.what)?.[1] ?? '';
      about.push(['flowLabel', flowId]);
    }
    const kinds = about.map((t) => textKindOf(model, names, t));
    if (issue.kind !== 'lineThroughText') {
      out.push({ defect: issue.kind, text: kinds.join(' + ') || '?', why: issue.kind });
      continue;
    }
    const [text] = about;
    const flowId = issue.what.split(' ')[0];
    const seen = probed.texts.find((t) => t.kind === text[0] && t.owner === text[1]);
    const why = isNoteLine(flowId)
      ? 'a note line drawn over it'
      : !seen
        ? 'not probed'
        : seen.moved
          ? 'moved by the drawing step'
          : seen.besideEnvelope
            ? 'moved beside its envelope'
            : seen.free
              ? 'free place not taken'
              : text[0] === 'caption'
                ? 'none free beside its shape'
                : 'none free on its line';
    out.push({ defect: issue.kind, text: kinds[0], why });
  }
  return out;
}

const { values: v } = parseArgs({
  options: {
    from: { type: 'string', default: '720000' },
    count: { type: 'string', default: '400' },
    style: { type: 'string', default: 'document' },
    bundle: { type: 'string' },
    workers: { type: 'string', default: '4' },
    direction: { type: 'string' },
    out: { type: 'string' },
    base: { type: 'string' },
  },
});

await loadParser();
const models = [];
for (let seed = Number(v.from); seed < Number(v.from) + Number(v.count); seed++) {
  const model = v.style === 'process' ? generate(seed) : generateDocument(seed);
  if (v.direction) {
    model.direction = v.direction;
  }
  models.push({ seed, model });
}
const workers = Number(v.workers);
const lab = await openLab(workers, v.bundle ? { bundle: path.resolve(v.bundle) } : {});
const results = await inParallel(models, workers, ({ model }) =>
  lab.check(write(model), model, probe)
);
await lab.close();
const rows = models.map(({ seed, model }, i) => {
  const r = results[i];
  if (r.error) {
    return { seed, error: r.error };
  }
  const kinds = {};
  for (const issue of r.issues) {
    kinds[issue.kind] = (kinds[issue.kind] ?? 0) + 1;
  }
  return {
    seed,
    kinds,
    misleading: r.issues
      .filter((x) => MISLEADING.includes(x.kind))
      .map((x) => `${x.kind} ${x.what}`),
    texts: textDefects(model, r.issues, r.probed),
    area: r.probed.width * r.probed.height,
    ms: r.ms,
  };
});
if (v.out) {
  writeFileSync(v.out, JSON.stringify(rows));
}

const summary = (all) => {
  const drawn = all.filter((r) => !r.error);
  const total = (k) => drawn.reduce((s, r) => s + (r.kinds[k] ?? 0), 0);
  const areas = drawn.map((r) => r.area).sort((a, b) => a - b);
  return {
    drawn,
    errors: all.length - drawn.length,
    total,
    unreadable: drawn.filter((r) => UNREADABLE.some((k) => r.kinds[k])).length,
    misleading: drawn.filter((r) => r.misleading.length).length,
    medianArea: areas[Math.floor(areas.length / 2)] ?? 0,
    ms: drawn.reduce((s, r) => s + r.ms, 0),
  };
};
const now = summary(rows);
const tally = (list, key) => {
  const counts = new Map();
  for (const x of list) {
    counts.set(x[key], (counts.get(x[key]) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
};
const defects = now.drawn.flatMap((r) => r.texts);
console.log(`${rows.length} diagrams, ${now.errors} not drawn`);
console.log('text defects by kind of text and why:');
for (const [text, n] of tally(defects, 'text')) {
  const whys = tally(
    defects.filter((d) => d.text === text),
    'why'
  )
    .map(([w, m]) => `${w} ${m}`)
    .join(', ');
  console.log(`  ${text.padEnd(22)} ${String(n).padStart(5)}  ${whys}`);
}
const before = v.base ? summary(JSON.parse(readFileSync(v.base, 'utf8'))) : undefined;
const row = (name, a, b) =>
  console.log(`  ${name.padEnd(28)} ${String(b ?? '').padStart(9)} ${String(a).padStart(9)}`);
console.log(`  ${''.padEnd(28)} ${(before ? 'base' : '').padStart(9)} ${'now'.padStart(9)}`);
for (const k of KINDS) {
  if (now.total(k) || before?.total(k)) {
    row(
      `${MISLEADING.includes(k) ? '! ' : UNREADABLE.includes(k) ? '~ ' : WATCHED.includes(k) ? '* ' : '  '}${k}`,
      now.total(k),
      before?.total(k)
    );
  }
}
row('diagrams hard to read', now.unreadable, before?.unreadable);
row('diagrams misleading', now.misleading, before?.misleading);
row('median area', Math.round(now.medianArea), before && Math.round(before.medianArea));
row('drawing ms', now.ms, before?.ms);
if (v.base) {
  const old = new Map(before.drawn.map((r) => [r.seed, r]));
  const pairs = now.drawn.map((r) => [old.get(r.seed), r]).filter(([b]) => b);
  const newly = pairs.filter(([b, r]) => !b.misleading.length && r.misleading.length);
  console.log(
    `newly misleading ${newly.length}: ${newly.map(([, r]) => `${r.seed} ${r.misleading.join('; ')}`).join(' | ')}`
  );
  const growth = pairs
    .map(([b, r]) => ({ seed: r.seed, ratio: r.area / b.area }))
    .sort((a, b) => b.ratio - a.ratio);
  console.log(
    `area: largest growth ${growth[0]?.ratio.toFixed(2)} (${growth[0]?.seed}), ` +
      `grew over 10% ${growth.filter((g) => g.ratio > 1.1).length}, over 40% ${growth.filter((g) => g.ratio > 1.4).length}`
  );
}
