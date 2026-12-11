#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Turns the layout defects of confidential diagrams into small anonymous ones.
 *
 *   node scripts/bpmn-triage.mjs [--out dir] [--cases 25] [--minutes 30] [--all] [--workers N] file-or-dir ...
 *
 * Reads .mmd and .mermaid files, and the bpmn-beta blocks of .md files, also in sub-folders. For
 * each kind of misleading defect it finds, it replaces every text and id of the diagram, takes
 * out every element the defect does not need, and checks that the defect is still there.
 *
 *   <out>/share/    report.md and the cases: no name, text, id or file name of yours
 *   <out>/private/  which case came from which file, with pictures of it: keep this to yourself
 *
 * It takes no new case up once --minutes are over, and the report is written again after each
 * case, so a run that is stopped leaves what it has.
 *
 * Nothing is sent anywhere, and nothing it prints names a file or quotes a diagram. --all also
 * takes defects that are hard to read but not misleading.
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  anonymise,
  assertAnonymous,
  FILLERS,
  mixedFiller,
  sameFiller,
} from './bpmn-lab/anonymise.mjs';
import { inParallel, openLab } from './bpmn-lab/browser.mjs';
import {
  countTable,
  cutsTo,
  familyOf,
  inspect,
  keyOf,
  shrinkTo,
  within,
} from './bpmn-lab/cases.mjs';
import { MISLEADING } from './bpmn-lab/measure.mjs';
import { loadParser, parse } from './bpmn-lab/model.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'bpmn-triage-out' },
    cases: { type: 'string', default: '25' },
    minutes: { type: 'string', default: '30' },
    workers: {
      type: 'string',
      default: String(Math.max(1, Math.min(8, availableParallelism() - 2))),
    },
    all: { type: 'boolean', default: false },
  },
});
if (!positionals.length) {
  console.error(
    'usage: node scripts/bpmn-triage.mjs [--out dir] [--cases N] [--minutes N] [--all] file-or-dir ...'
  );
  process.exit(2);
}
const share = path.join(values.out, 'share');
const secret = path.join(values.out, 'private');
const workers = Number(values.workers);
const end = Date.now() + Number(values.minutes) * 60_000;
/** How long one case may take: what is found by then is written, if not as small as it could be. */
const CASE_TIME = 3 * 60_000;
/** A case is to show a few steps, not a whole process: a larger one is not written. */
const MOST_ELEMENTS = 40;

async function* filesIn(place) {
  if (!(await stat(place)).isDirectory()) {
    yield place;
    return;
  }
  for (const entry of await readdir(place, { withFileTypes: true })) {
    const inner = path.join(place, entry.name);
    if (
      entry.isDirectory() &&
      entry.name !== 'node_modules' &&
      path.resolve(inner) !== path.resolve(values.out)
    ) {
      yield* filesIn(inner);
    } else if (/\.(?:mmd|mermaid|md)$/i.test(entry.name)) {
      yield inner;
    }
  }
}

const diagrams = [];
for (const place of positionals) {
  for await (const file of filesIn(place)) {
    const content = await readFile(file, 'utf8');
    const blocks = /\.md$/i.test(file)
      ? [...content.matchAll(/^[\t ]*(`{3,}|~{3,})[\t ]*mermaid\b[^\n]*\n(.*?)^[\t ]*\1/gms)].map(
          (m) => m[2]
        )
      : [content];
    for (const [i, text] of blocks.filter((b) => /^\s*bpmn-beta\b/m.test(b)).entries()) {
      diagrams.push({ name: blocks.length > 1 ? `${file} (block ${i + 1})` : file, text });
    }
  }
}
console.log(`${diagrams.length} bpmn-beta diagrams found.`);
if (!diagrams.length) {
  process.exit(2);
}

await loadParser();
const lab = await openLab(workers);
// Only what this script writes is cleared, so an old case is not taken for a new one.
await rm(share, { recursive: true, force: true });
await rm(secret, { recursive: true, force: true });
await mkdir(share, { recursive: true });
await mkdir(secret, { recursive: true });

let checked = 0;
const rows = await inParallel(diagrams, workers, async ({ name, text }) => {
  let model;
  try {
    model = parse(text);
  } catch (error) {
    return { name, failure: 'refused', error: String(error?.message ?? error), defects: [] };
  }
  const row = { name, model, ...(await inspect(lab, model)) };
  if (++checked % 100 === 0) {
    console.log(`${checked} of ${diagrams.length} checked`);
  }
  return row;
});

// One candidate per family, from the smallest diagram that shows it.
const families = new Map();
for (const row of rows
  .filter((r) => r.model)
  .sort((a, b) => a.model.nodes.length - b.model.nodes.length)) {
  const found = row.failure
    ? [{ failure: row.failure, flows: [], shapes: [], family: row.failure }]
    : row.defects
        .filter((d) => values.all || MISLEADING.includes(d.kind))
        .map((d) => ({ ...d, family: familyOf(d, row.model) }));
  for (const defect of found) {
    const known = families.get(defect.family) ?? { family: defect.family, sources: [] };
    known.sources.push({ row, defect });
    families.set(defect.family, known);
  }
}

/** The defect as it is named once the diagram's ids are the anonymous ones. */
const renamed = (defect, { model, names }) =>
  defect.failure
    ? defect
    : {
        ...defect,
        key: keyOf({ ...defect, shapes: defect.shapes.map((id) => names.get(id) ?? id) }, model),
      };
const shows = async (model, target) => {
  const found = await inspect(lab, model);
  return target.failure
    ? found.failure === target.failure
    : found.defects.find((d) => d.key === target.key);
};
const MIXES = Array.from({ length: 24 }, (_, i) => mixedFiller(i + 1));
/** An anonymous version of the model that still has the defect, with whichever filler keeps it. */
async function disguise(model, defect, until = Infinity, fillers = [...FILLERS, ...MIXES]) {
  for (const filler of fillers) {
    if (Date.now() >= until) {
      return undefined;
    }
    const hidden = anonymise(model, filler);
    const target = renamed(defect, hidden);
    if (await shows(hidden.model, target)) {
      return { ...hidden, target };
    }
  }
}
/** A case, or just the `outline` of one: the elements it takes, where the defect needs the true texts. */
async function makeCase({ row, defect }, until) {
  // Other texts have other widths, which can take a defect away in one part and not in another.
  let least;
  let hidden;
  for await (const part of cutsTo(lab, row.model, defect, { until })) {
    least ??= part;
    hidden = await disguise(part, within(defect, row.model, part), until);
    if (hidden) {
      break;
    }
  }
  if (!hidden) {
    const start = least ?? row.model;
    const first = within(defect, row.model, start);
    const { model } = await shrinkTo(lab, start, first, { until });
    const target = within(first, start, model);
    hidden = await disguise(model, target);
    if (!hidden) {
      return { ...anonymise(model), target, outline: true };
    }
  }
  const { model } = await shrinkTo(lab, hidden.model, hidden.target, { until });
  // Numbered again, so the ids do not tell how large the diagram was.
  const found = hidden.target.failure ? hidden.target : await shows(model, hidden.target);
  const last = found && (await disguise(model, found, Infinity, [sameFiller]));
  return last ?? { ...hidden, model: hidden.model };
}

const picked = [...families.values()]
  .sort((a, b) => b.sources.length - a.sources.length)
  .slice(0, Number(values.cases));
console.log(`${families.size} families of defects. Making ${picked.length} cases.`);
const cases = [];
let writing = Promise.resolve();
await inParallel(picked, workers, async (entry, i) => {
  if (Date.now() >= end) {
    return;
  }
  const until = Math.min(end, Date.now() + CASE_TIME);
  const id = `case-${String(i + 1).padStart(3, '0')}`;
  const result = { id, ...entry };
  // Another diagram with the same family may keep the defect where the first does not.
  for (const source of entry.sources.slice(0, 3)) {
    result.source = source;
    // One case that goes wrong is not to cost the others. The message may quote a diagram.
    const made = await makeCase(source, until).catch(() => undefined);
    const size = made?.model.nodes.length;
    if (made && size <= MOST_ELEMENTS && (!result.text || !made.outline || size < result.size)) {
      assertAnonymous(made.text);
      Object.assign(result, { text: made.text, size, outline: made.outline });
      await writeFile(path.join(share, `${id}.mmd`), made.text);
      if (!made.target.failure) {
        const { flows } = (!made.outline && (await shows(made.model, made.target))) || made.target;
        await lab.shoot(made.text, path.join(share, `${id}.png`), flows).catch(() => undefined);
      }
      if (!made.outline) {
        break;
      }
    }
    if (Date.now() >= until) {
      break;
    }
  }
  const { row, defect } = result.source;
  if (!row.failure) {
    await lab
      .shoot(row.text, path.join(secret, `${id}-source.png`), defect.flows)
      .catch(() => undefined);
  }
  const outcome = result.text ? `${result.size} elements` : 'could not be made anonymous';
  console.log(`${id}: ${outcome}${result.outline ? ', outline only' : ''}`);
  cases[i] = result;
  writing = writing.then(writeReport);
  await writing;
});
await writeReport();
await lab.close();

async function writeReport() {
  const affected = rows.filter((r) => r.defects.some((d) => MISLEADING.includes(d.kind))).length;
  // The places of the cases that are not made yet are empty.
  const done = cases.filter(Boolean);
  const made = done.filter((c) => c.text);
  const report = `# Layout defects, anonymised

${rows.length} diagrams checked, ${affected} with a misleading defect. ${families.size} families of defects, ${made.length} of them as cases below.

${countTable(rows)}

## Cases

${made.map((c) => `### ${c.id}\n\n${c.family}. Seen ${c.sources.length} times.${c.outline ? ' Outline only: the defect needs the true texts to show.' : ''}\n\n\`\`\`\n${c.text}\`\`\``).join('\n\n')}
${
  done.length > made.length
    ? `\n## Without a case\n\nThese need the true texts to show, or took too long, so there is no diagram of them.\n\n${done
        .filter((c) => !c.text)
        .map((c) => `- ${c.family}. Seen ${c.sources.length} times.`)
        .join('\n')}\n`
    : ''
}${
    families.size > done.length
      ? `\n## Not looked into\n\n${[...families.values()]
          .filter((f) => !done.some((c) => c.family === f.family))
          .map((f) => `- ${f.family}. Seen ${f.sources.length} times.`)
          .join('\n')}\n`
      : ''
  }`;
  await writeFile(path.join(share, 'report.md'), report);
  await writeFile(
    path.join(secret, 'index.md'),
    `# Private: names your files. Do not share.

${done
  .map(
    (c) =>
      `## ${c.id}${c.text ? '' : ' (no shared case)'}\n\n${c.family}\n\n${[
        ...new Set(
          c.sources.map(({ row, defect }) => `- ${row.name}: ${defect.what ?? row.error}`)
        ),
      ].join('\n')}`
  )
  .join('\n\n')}
${rows
  .filter((r) => r.failure === 'refused')
  .map((r) => `\n- Not a valid diagram: ${r.name}: ${r.error}`)
  .join('')}
`
  );
}

const misled = rows.filter((r) => r.defects.some((d) => MISLEADING.includes(d.kind))).length;
console.log(`
${rows.length} diagrams checked, ${misled} with a misleading defect. ${cases.filter((c) => c?.text).length} cases of ${families.size} families written.
Read ${path.join(share, 'report.md')} before you share it. Keep ${secret} to yourself.`);
