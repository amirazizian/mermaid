#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Turns the layout defects of confidential diagrams into small anonymous ones.
 *
 *   node scripts/bpmn-triage.mjs [--out dir] [--cases 25] [--all] [--workers N] file-or-dir ...
 *
 * Reads .mmd and .mermaid files, and the bpmn-beta blocks of .md files, also in sub-folders. For
 * each kind of misleading defect it finds, it replaces every text and id of the diagram, takes
 * out every element the defect does not need, and checks that the defect is still there.
 *
 *   <out>/share/    report.md and the cases: no name, text, id or file name of yours
 *   <out>/private/  which case came from which file, with pictures of it: keep this to yourself
 *
 * Nothing is sent anywhere, and nothing it prints names a file or quotes a diagram. --all also
 * takes defects that are hard to read but not misleading.
 */
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { anonymise, assertAnonymous, FILLERS } from './bpmn-lab/anonymise.mjs';
import { inParallel, openLab } from './bpmn-lab/browser.mjs';
import { countTable, familyOf, inspect, keyOf, shrinkTo } from './bpmn-lab/cases.mjs';
import { MISLEADING } from './bpmn-lab/measure.mjs';
import { loadParser, parse } from './bpmn-lab/model.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string', default: 'bpmn-triage-out' },
    cases: { type: 'string', default: '25' },
    workers: {
      type: 'string',
      default: String(Math.max(1, Math.min(8, availableParallelism() - 2))),
    },
    all: { type: 'boolean', default: false },
  },
});
if (!positionals.length) {
  console.error(
    'usage: node scripts/bpmn-triage.mjs [--out dir] [--cases N] [--all] file-or-dir ...'
  );
  process.exit(2);
}
const share = path.join(values.out, 'share');
const secret = path.join(values.out, 'private');
const workers = Number(values.workers);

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

const rows = await inParallel(diagrams, workers, async ({ name, text }) => {
  let model;
  try {
    model = parse(text);
  } catch (error) {
    return { name, failure: 'refused', error: String(error?.message ?? error), defects: [] };
  }
  return { name, model, ...(await inspect(lab, model)) };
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
/** An anonymous version of the model that still has the defect, with whichever filler keeps it. */
async function disguise(model, defect) {
  for (const filler of FILLERS) {
    const hidden = anonymise(model, filler);
    const target = renamed(defect, hidden);
    if (await shows(hidden.model, target)) {
      return { ...hidden, target };
    }
  }
}
async function makeCase({ row, defect }) {
  // Anonymous first, so that all the rest works on a diagram without any content.
  let hidden = await disguise(row.model, defect);
  if (!hidden) {
    // The defect needs the texts' true widths: without most of the diagram it may not.
    const { model } = await shrinkTo(lab, row.model, defect);
    const flows = defect.flows.map((i) => {
      const f = row.model.flows[i];
      return model.flows.findIndex((g) => g.from === f.from && g.to === f.to && g.kind === f.kind);
    });
    hidden = await disguise(model, { ...defect, flows });
  }
  if (!hidden) {
    return undefined;
  }
  const { model } = await shrinkTo(lab, hidden.model, hidden.target);
  // Numbered again, so the ids do not tell how large the diagram was.
  const found = hidden.target.failure ? hidden.target : await shows(model, hidden.target);
  const last = found && (await disguise(model, found));
  return last ?? { ...hidden, model: hidden.model };
}

const picked = [...families.values()]
  .sort((a, b) => b.sources.length - a.sources.length)
  .slice(0, Number(values.cases));
const cases = await inParallel(picked, workers, async (entry, i) => {
  const id = `case-${String(i + 1).padStart(3, '0')}`;
  const result = { id, ...entry };
  // Another diagram with the same family may keep the defect where the first does not.
  for (const source of entry.sources.slice(0, 3)) {
    result.source = source;
    const made = await makeCase(source);
    if (made) {
      assertAnonymous(made.text);
      const flows = made.target.failure ? [] : (await shows(made.model, made.target)).flows;
      await writeFile(path.join(share, `${id}.mmd`), made.text);
      if (!made.target.failure) {
        await lab.shoot(made.text, path.join(share, `${id}.png`), flows);
      }
      result.text = made.text;
      result.size = made.model.nodes.length;
      break;
    }
  }
  const { row, defect } = result.source;
  if (!row.failure) {
    await lab
      .shoot(row.text, path.join(secret, `${id}-source.png`), defect.flows)
      .catch(() => undefined);
  }
  console.log(`${id}: ${result.text ? `${result.size} elements` : 'could not be made anonymous'}`);
  return result;
});
await lab.close();

const affected = rows.filter((r) => r.defects.some((d) => MISLEADING.includes(d.kind))).length;
const made = cases.filter((c) => c.text);
const report = `# Layout defects, anonymised

${rows.length} diagrams checked, ${affected} with a misleading defect. ${families.size} families of defects, ${made.length} of them as cases below.

${countTable(rows)}

## Cases

${made.map((c) => `### ${c.id}\n\n${c.family}. Seen ${c.sources.length} times.\n\n\`\`\`\n${c.text}\`\`\``).join('\n\n')}
${
  cases.length > made.length
    ? `\n## Without a case\n\nThese need the true texts to show, so there is no diagram of them.\n\n${cases
        .filter((c) => !c.text)
        .map((c) => `- ${c.family}. Seen ${c.sources.length} times.`)
        .join('\n')}\n`
    : ''
}`;
await writeFile(path.join(share, 'report.md'), report);
await writeFile(
  path.join(secret, 'index.md'),
  `# Private: names your files. Do not share.

${cases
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
console.log(`
${rows.length} diagrams checked, ${affected} with a misleading defect. ${made.length} cases written.
Read ${path.join(share, 'report.md')} before you share it. Keep ${secret} to yourself.`);
