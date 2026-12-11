import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBpmn } from '../../packages/mermaid/src/diagrams/bpmn/parser/bpmn.parser.js';
import { anonymise, assertAnonymous, FILLERS, mixedFiller, sameFiller } from './anonymise.mjs';
import { isTidy } from './cases.mjs';
import { generateDocument } from './document.mjs';
import { generate } from './generate.mjs';
import { flowEnds, parse, useParser, write } from './model.mjs';
import { mutate } from './mutate.mjs';
import { shrink, surroundings } from './shrink.mjs';

const samples = path.resolve(__dirname, '../../e2e/platform/dev-diagrams/diagrams/bpmn');
const files = readdirSync(samples).filter((f) => f.endsWith('.mmd'));
const read = (file: string) => readFileSync(path.join(samples, file), 'utf8');

const SECRET = `---
title: Zurbrugg claims
---
%%{init: {"theme": "dark"}}%%
bpmn-beta LR
title Zurbrugg payout
accTitle: Zurbrugg accessible
accDescr: Zurbrugg description
  %% Zurbrugg comment
  pool zurbrugg "Zurbrugg AG"
    lane fraudDesk "Fraud desk Ärzte 保険"
      start message claimIn "Claim 4711 received"
      data d1 "Police" @{ state: "geprüft" }
      user task checkFraud "Check (Fraud) & 'score' é"
        boundary timer late "14 days"
      xor decide
      end paidOut "Paid"
  group vip "VIP" @{ members: [checkFraud, decide] }
  claimIn --> checkFraud -- Müller says yes --> decide
  decide big@--> paidOut
  big@{ condition: "amount > 250000 CHF" }
  late --> paidOut
  d1 ..> checkFraud
`;

useParser(parseBpmn);

describe('model', () => {
  it.each(files)('writes %s so that it parses to the same model', (file) => {
    const model = parse(read(file));
    // Generated ids and the ids of flows are written anew, and levels follow the indentation.
    const plain = ({ nodes, flows, direction }: ReturnType<typeof parse>) => ({
      direction,
      nodes: nodes.map(({ level: _, ...node }) => node),
      flows: flows.map(({ id: _, ...flow }) => flow),
    });
    expect(plain(parse(write(model)))).toEqual(plain(model));
  });

  it('gives a flow into an expanded sub-process the frame as a place to end', () => {
    const model = parse(`bpmn-beta LR
  pool a "A"
    task t "T"
  pool b "B"
    subprocess s "S"
      task u "U"
  t -.-> u
`);
    expect(flowEnds(model)).toEqual([{ from: ['t'], to: ['s-u', 's'] }]);
  });
});

describe('anonymise', () => {
  it.each(FILLERS)('keeps nothing a person wrote, with filler %s', (filler) => {
    const { text } = anonymise(parse(SECRET), filler);
    const words = SECRET.match(/[\p{L}\p{N}]{3,}/gu)!;
    const syntax = new Set(
      'bpmn beta pool lane start message data state user task boundary timer xor end group members condition label'.split(
        ' '
      )
    );
    for (const word of words.filter((w) => !syntax.has(w))) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
    expect(text).not.toMatch(/[^\n -~]/);
    expect(() => parse(text)).not.toThrow();
  });

  it('keeps the structure and the lengths of the words', () => {
    const model = parse(SECRET);
    const { model: hidden } = anonymise(model);
    expect(hidden.nodes.map((n) => n.keyword)).toEqual(model.nodes.map((n) => n.keyword));
    expect(hidden.flows).toHaveLength(model.flows.length);
    expect(hidden.nodes.find((n) => n.keyword === 'start')!.label).toBe('Nnnnn 0000 nnnnnnnn');
  });

  it.each(files)('is accepted by the check on %s', (file) => {
    expect(() => anonymise(parse(read(file)))).not.toThrow();
  });

  it.each([
    'bpmn-beta LR\n  task t1 "Claim"\n',
    'bpmn-beta LR\n  task claim "Nnnn"\n',
    'bpmn-beta LR\n  %% claim\n',
    'bpmn-beta LR\n  data d1 "Nn" @{ state: geheim }\n',
  ])('refuses a text with content: %j', (text) => {
    expect(() => assertAnonymous(text)).toThrow(/anonymous/);
  });
});

describe('generate and mutate', () => {
  const seeds = Array.from({ length: 300 }, (_, i) => i + 1);

  // Takes seconds here and several times that on a CI machine, so it has a limit of its own.
  it('gives diagrams the parser takes', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      expect(() => parse(write(generate(seed))), `seed ${seed}`).not.toThrow();
    }
  }, 60_000);

  it('gives process documentation the parser takes', () => {
    for (const seed of seeds) {
      expect(() => parse(write(generateDocument(seed))), `seed ${seed}`).not.toThrow();
    }
  });

  it('gives the same diagram for the same seed', () => {
    expect(write(generate(7))).toBe(write(generate(7)));
    expect(write(generate(7))).not.toBe(write(generate(8)));
  });

  it('edits a diagram into another one, and leaves the given one alone', () => {
    const base = parse(read('01-order-handling.mmd'));
    const before = write(base);
    const edited = seeds.map((seed) => write(mutate(base, seed).model));
    expect(write(base)).toBe(before);
    expect(new Set(edited).size).toBeGreaterThan(20);
    for (const text of edited) {
      expect(() => parse(text)).not.toThrow();
    }
  });
});

describe('isTidy', () => {
  it.each([
    ['bpmn-beta LR\n  task a "A"\n', true],
    ['bpmn-beta LR\n  lane l "L"\n    task a "A"\n', true],
    ['bpmn-beta LR\n  pool p "P"\n    task a "A"\n', true],
    ['bpmn-beta LR\n  pool p "P"\n  task a "A"\n', false],
    ['bpmn-beta LR\n  task a "A"\n  lane l "L"\n', false],
    ['bpmn-beta LR\n  pool p "P"\n    task a "A"\n    lane l "L"\n', false],
  ])('tells whether elements are in lanes: %j', (text, tidy) => {
    expect(isTidy(parse(text))).toBe(tidy);
  });

  it('holds for what the generator makes', () => {
    for (let seed = 1; seed <= 500; seed++) {
      expect(isTidy(generate(seed)), `seed ${seed}`).toBe(true);
    }
  });
});

describe('mixedFiller', () => {
  it('gives each text one letter, whatever the text was', () => {
    const model = generate(5, { min: 30 });
    const other = {
      ...model,
      nodes: model.nodes.map((n) => (n.label ? { ...n, label: 'Ab 1' } : n)),
    };
    const letters = (m: typeof model) =>
      anonymise(m, mixedFiller(7)).model.nodes.map((n) => n.label && sameFiller(n.label));
    expect(new Set(letters(model)).size).toBeGreaterThan(2);
    expect(letters(other)).toEqual(letters(model));
  });

  it('is kept when an anonymous diagram is numbered again', () => {
    const { model, text } = anonymise(generate(5, { min: 30 }), mixedFiller(7));
    expect(anonymise(model, sameFiller).text).toBe(text);
  });
});

describe('surroundings', () => {
  const model = parse(
    'bpmn-beta LR\n  pool p "P"\n' +
      ['a', 'b', 'c', 'd', 'e'].map((id) => `    task ${id} "${id}"\n`).join('') +
      '  a --> b --> c --> d --> e\n'
  );

  it('grows by one flow at a time and leaves the whole diagram out', () => {
    const parts = [...surroundings(model, ['c'])].map((part) => part.nodes.map((n) => n.id));
    expect(parts).toEqual([
      ['p', 'c'],
      ['p', 'b', 'c', 'd'],
    ]);
  });
});

describe('shrink', () => {
  it('starts nothing once its time is over', async () => {
    const model = generate(3);
    const { model: same, spent } = await shrink(model, () => Promise.resolve(true), {
      until: Date.now() - 1,
    });
    expect(same).toBe(model);
    expect(spent).toBe(0);
  });

  it('keeps only what the property needs', async () => {
    const model = generate(3, { min: 30 });
    const { from, to } = model.flows[5];
    const { model: small } = await shrink(model, (m) =>
      Promise.resolve(m.flows.some((f) => f.from === from && f.to === to))
    );
    expect(small.nodes.map((n) => n.id).sort()).toEqual([from, to].sort());
    expect(small.flows).toHaveLength(1);
  });

  it('gives the diagram back when nothing can go', async () => {
    const model = generate(3);
    const { model: same, spent } = await shrink(model, () => Promise.resolve(false), {
      budget: 50,
    });
    expect(same).toBe(model);
    expect(spent).toBeLessThanOrEqual(50);
  });
});
