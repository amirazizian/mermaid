#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Looks for layout defects in diagrams nobody wrote: random ones, and small edits of given ones.
 * Every defect kept is shrunk to the smallest diagram that still shows it.
 *
 *   node scripts/bpmn-fuzz.mjs [--count 300] [--seed 1] [--out dir] [--cases 12] [--all]
 *                              [--max 40] [--workers N] [base.mmd ...]
 *
 * --count  diagrams to draw; with base files, half are random and half are edits of those
 * --seed   the first seed; the same seed and count draw the same diagrams
 * --cases  how many defects to shrink, one per family (see familyOf in bpmn-lab/cases.mjs)
 * --style  process (blocks of steps across lanes) or document (long notes, data stores and messages,
 *          as in process documentation)
 * --all    also shrink defects that are hard to read but not misleading
 * --out    where cases (.mmd, .png with the flows concerned in red) and report.md are written
 *
 * Exit code 1 when a misleading defect was found or a diagram could not be drawn.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { inParallel, openLab } from './bpmn-lab/browser.mjs';
import { countTable, familyOf, inspect, isValid, shrinkTo } from './bpmn-lab/cases.mjs';
import { generateDocument } from './bpmn-lab/document.mjs';
import { generate } from './bpmn-lab/generate.mjs';
import { MISLEADING } from './bpmn-lab/measure.mjs';
import { loadParser, readModel } from './bpmn-lab/model.mjs';
import { mutate } from './bpmn-lab/mutate.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    count: { type: 'string', default: '300' },
    seed: { type: 'string', default: '1' },
    cases: { type: 'string', default: '12' },
    max: { type: 'string', default: '40' },
    out: { type: 'string', default: 'bpmn-fuzz-out' },
    workers: {
      type: 'string',
      default: String(Math.max(1, Math.min(12, availableParallelism() - 2))),
    },
    all: { type: 'boolean', default: false },
    style: { type: 'string', default: 'process' },
  },
});
const [count, seed, cases, max, workers] = [
  values.count,
  values.seed,
  values.cases,
  values.max,
  values.workers,
].map(Number);

await loadParser();
const bases = await Promise.all(positionals.map(readModel));
const lab = await openLab(workers);
await mkdir(values.out, { recursive: true });

let drawn = 0;
const rows = await inParallel(Array.from({ length: count }), workers, async (_, i) => {
  const at = seed + i;
  let origin = `seed ${at}`;
  let model;
  if (bases.length && i % 2) {
    const which = Math.floor(i / 2) % bases.length;
    const { model: edited, edit } = mutate(bases[which], at);
    model = edited;
    origin = `${path.basename(positionals[which])}, edit "${edit}", seed ${at}`;
  } else {
    model = (values.style === 'document' ? generateDocument : generate)(at, { max });
  }
  if (!isValid(model)) {
    return { origin, skipped: true, defects: [] };
  }
  const found = await inspect(lab, model);
  if (++drawn % 50 === 0) {
    console.error(`${drawn} drawn`);
  }
  return { origin, model, ...found };
});

const valid = rows.filter((r) => !r.skipped);
const kinds = (r) => r.defects.filter((d) => values.all || MISLEADING.includes(d.kind));
// One candidate per family, taken from the smallest diagram that shows it.
const families = new Map();
for (const row of [...valid].sort((a, b) => a.model.nodes.length - b.model.nodes.length)) {
  const found = row.failure
    ? [{ failure: row.failure, family: row.failure }]
    : kinds(row).map((d) => ({ ...d, family: familyOf(d, row.model) }));
  for (const defect of found) {
    const known = families.get(defect.family);
    if (known) {
      known.times++;
    } else {
      families.set(defect.family, { row, defect, times: 1 });
    }
  }
}
// The most frequent families first, but every kind has its turn.
const queue = [];
const byKind = Map.groupBy(
  [...families.values()].sort((a, b) => b.times - a.times),
  (f) => f.defect.kind ?? f.defect.failure
);
while ([...byKind.values()].some((list) => list.length)) {
  for (const list of byKind.values()) {
    if (list.length) {
      queue.push(list.shift());
    }
  }
}
const shrunk = await inParallel(
  queue.slice(0, cases),
  workers,
  async ({ row, defect, times }, i) => {
    const { model, spent } = await shrinkTo(lab, row.model, defect);
    const name = `case-${String(i + 1).padStart(3, '0')}`;
    const { text, defects, error } = await inspect(lab, model);
    const flows = defects.find((d) => d.key === defect.key)?.flows ?? [];
    await writeFile(path.join(values.out, `${name}.mmd`), text);
    if (!error) {
      await lab.shoot(text, path.join(values.out, `${name}.png`), flows);
    }
    console.error(
      `${name}: ${row.model.nodes.length} to ${model.nodes.length} elements, ${spent} tries`
    );
    return { name, text, times, model, origin: row.origin, family: defect.family, error };
  }
);
await lab.close();

const misleading = valid.filter((r) => r.defects.some((d) => MISLEADING.includes(d.kind)));
const summary = `${valid.length} diagrams drawn from seed ${seed}, ${rows.length - valid.length} skipped as not valid. ${misleading.length} have a misleading defect.`;
const isMisleading = (r) => r.defects.some((d) => MISLEADING.includes(d.kind));
const groups = Map.groupBy(valid, (r) => {
  const size = Math.ceil(r.model.nodes.length / 10) * 10;
  return `${r.origin.startsWith('seed') ? 'random' : 'edit of a given diagram'}, ${size - 9} to ${size} elements`;
});
const sizes = [
  '| Diagrams | Drawn | Misleading |',
  '| --- | ---: | ---: |',
  ...[...groups]
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([name, list]) => `| ${name} | ${list.length} | ${list.filter(isMisleading).length} |`),
].join('\n');
const report = `# Layout fuzzing

${summary}

${countTable(valid)}

${sizes}

## Cases

${shrunk
  .map(
    (c) => `### ${c.name}

${c.family}. Seen ${c.times} times; from ${c.origin}; ${c.model.nodes.length} elements.${c.error ? ` Error: ${c.error.split('\n')[0]}` : ''}

\`\`\`
${c.text}\`\`\``
  )
  .join('\n\n')}
`;
await writeFile(path.join(values.out, 'report.md'), report);
console.log(
  `${summary}\n\n${countTable(valid)}\n\n${sizes}\n\n${families.size} families, ${shrunk.length} shrunk. See ${path.join(values.out, 'report.md')}`
);
process.exitCode = misleading.length || valid.some((r) => r.failure) ? 1 : 0;
