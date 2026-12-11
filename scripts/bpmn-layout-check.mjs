#!/usr/bin/env node
/* eslint-disable no-console -- a command-line tool reports on the console */
/**
 * Renders diagram files in Chromium and counts layout defects, so a change to the layout can be
 * judged by numbers as well as by eye.
 *
 *   node scripts/bpmn-layout-check.mjs [--tb] [--both] [--detail] [--json out.json] [--strict] file.mmd ...
 *
 * --tb renders each file top to bottom instead of as written, --both renders it both ways.
 * Defects counted, per diagram:
 *   lineThroughShape  a flow passes over a shape that is not one of its ends
 *   lineThroughOwnEnd a flow runs under the shape it starts or ends at
 *   endOff            a flow's tip is not at the shape it is declared to start or end at
 *   lineThroughText   a flow passes over a caption, a flow label, a lane or frame title
 *                     (its own label excepted)
 *   lineOnLine        two flows run along the same track for more than 6px, other than as
 *   tangled           two flows that cross and run within 8px beside each other for 24px or more
 *   sharedTrunk       two flows from one shape, or to one, that share a track
 *   textOnText        two texts overlap
 *   textOnShape       a text overlaps a shape it does not belong to
 *   shapeOnShape      two shapes overlap (a boundary event on its host excepted)
 *   detour            a flow is more than 2.2 times as long as the straight distance between its
 *                     ends, and at least 120px longer
 *   bends             bends beyond 4 in one flow, summed
 *   aroundOwnEnd      a flow loops round, or comes back past, the shape it starts or ends at
 *   hugsShape         a flow runs along another shape's side within 6px
 *   labelAway         a flow label more than 8px from its own line: neither on it nor beside it
 *   labelOnBorder     a flow label across a lane or pool border
 *   envelopeOnLine    a message envelope on another flow, a text or a shape
 *   crossing          two flows cross (counted, not always avoidable)
 *   outsideLane       a shape, or its caption, reaches outside the innermost lane or pool body
 *                     that holds the shape's centre (association lines are flows like any other
 *                     and count in the categories above)
 *   boundaryLeg       a flow at a boundary event that does not meet the event's ring, or whose
 *                     first leg runs on or under the host the event sits on
 *   cornerPort        a flow that meets an activity or a frame at a corner, within its corner
 *                     radius and a few px of it
 * A diagram is measured at its natural size. Exit code 0, the numbers are the result; with
 * --strict the exit code is 1 when a diagram fails to draw or has a defect that can mislead a
 * reader (MISLEADING in bpmn-lab/measure.mjs).
 *
 * See bpmn-fuzz.mjs to look for defects in generated diagrams, and bpmn-triage.mjs to turn the
 * defects of confidential diagrams into small anonymous ones.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openLab } from './bpmn-lab/browser.mjs';
import { KINDS, MISLEADING } from './bpmn-lab/measure.mjs';
import { loadParser, parse } from './bpmn-lab/model.mjs';

const args = process.argv.slice(2);
const opts = { tb: false, both: false, detail: false, strict: false, json: undefined, files: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--tb') {
    opts.tb = true;
  } else if (a === '--both') {
    opts.both = true;
  } else if (a === '--detail') {
    opts.detail = true;
  } else if (a === '--strict') {
    opts.strict = true;
  } else if (a === '--json') {
    opts.json = args[++i];
  } else {
    opts.files.push(a);
  }
}

const withDirection = (text, direction) =>
  text.replace(/^(\s*bpmn-beta)(?:[\t ]+(?:LR|RL|TB|TD|BT))?[\t ]*$/m, `$1 ${direction}`);

await loadParser();
const lab = await openLab(1);
const results = [];
const variants = opts.both ? ['LR', 'TB'] : [opts.tb ? 'TB' : undefined];
for (const file of opts.files) {
  const source = await readFile(file, 'utf8');
  for (const direction of variants) {
    const text = direction ? withDirection(source, direction) : source;
    let model;
    try {
      model = parse(text);
    } catch {
      // Not a bpmn diagram, or one the drawing below reports the error of.
    }
    const result = await lab.check(text, model);
    const name = `${path.basename(file)}${direction ? ` ${direction}` : ''}`;
    if (result.error) {
      results.push({ name, error: result.error });
      continue;
    }
    const counts = Object.fromEntries(
      KINDS.map((k) => [k, result.issues.filter((i) => i.kind === k).length])
    );
    results.push({ name, counts, issues: result.issues });
  }
}
await lab.close();

const pad = (s, n) => String(s).padEnd(n);
console.log(
  pad('diagram', 40) +
    KINDS.map((k) =>
      pad(
        k
          .replace(/([A-Z])/g, ' $1')
          .split(' ')
          .map((w) => w[0])
          .join(''),
        5
      )
    ).join('') +
    'total'
);
const totals = Object.fromEntries(KINDS.map((k) => [k, 0]));
for (const r of results) {
  if (r.error) {
    console.log(pad(r.name, 40) + 'ERROR ' + r.error);
    continue;
  }
  const total = KINDS.reduce((s, k) => s + r.counts[k], 0);
  for (const k of KINDS) {
    totals[k] += r.counts[k];
  }
  console.log(pad(r.name, 40) + KINDS.map((k) => pad(r.counts[k] || '.', 5)).join('') + total);
  if (opts.detail) {
    for (const i of r.issues) {
      console.log(`    ${i.kind}: ${i.what}`);
    }
  }
}
console.log(
  pad('TOTAL', 40) +
    KINDS.map((k) => pad(totals[k], 5)).join('') +
    KINDS.reduce((s, k) => s + totals[k], 0)
);
console.log('columns: ' + KINDS.join(', '));
if (opts.json) {
  await writeFile(opts.json, JSON.stringify(results, null, 2));
}
if (opts.strict && results.some((r) => r.error || MISLEADING.some((kind) => r.counts[kind] > 0))) {
  process.exitCode = 1;
}
