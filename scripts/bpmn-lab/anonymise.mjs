/**
 * Takes everything a person wrote out of a diagram: every letter of a text becomes one filler
 * letter, every digit a 0, and every id a number. Nothing here tries to recognise names; it
 * keeps no text at all. Word lengths stay, since the layout depends on them.
 */
import { renameIds, write } from './model.mjs';
import { randomFrom } from './random.mjs';

/** Letters tried in turn as filler: their widths differ, and a defect may need one of them. */
export const FILLERS = ['n', 'e', 'x', 'o', 'a', 'i'];

/**
 * Draws a filler for each text by chance, whatever the text is: widths that differ from one text
 * to the next bring out defects that one filler for all of them does not.
 */
export const mixedFiller = (seed) => {
  const { pick } = randomFrom(seed);
  return () => pick(FILLERS);
};

/** Keeps the filler each text of an anonymous diagram has. */
export const sameFiller = (text) => /[a-z]/i.exec(text)?.[0].toLowerCase() ?? FILLERS[0];

const PREFIX = {
  pool: 'p',
  lane: 'l',
  group: 'g',
  event: 'e',
  gateway: 'w',
  activity: 't',
  data: 'd',
  store: 's',
  annotation: 'a',
};

const mask = (text, fillerFor) => {
  if (text === undefined) {
    return undefined;
  }
  const filler = typeof fillerFor === 'function' ? fillerFor(String(text)) : fillerFor;
  return String(text)
    .normalize('NFC')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/\p{Nd}/gu, '0')
    .replace(/\p{Lu}/gu, filler.toUpperCase())
    .replace(/[^ 0A-Z]/gu, filler)
    .replace(/[A-Z]/g, filler.toUpperCase());
};

/** `filler` is a letter, or gives one for each text. */
export function anonymise(model, filler = FILLERS[0]) {
  const { model: renamed, names } = renameIds(model, (n, i) => `${PREFIX[n.kind]}${i + 1}`);
  const masked = {
    direction: renamed.direction,
    nodes: renamed.nodes.map((n) => ({
      ...n,
      label: mask(n.label, filler),
      ...(n.state ? { state: mask(n.state, filler) } : {}),
    })),
    flows: renamed.flows.map((f) => ({
      ...f,
      id: undefined,
      ...(f.label === undefined ? {} : { label: mask(f.label, filler) }),
      ...(f.condition === undefined ? {} : { condition: mask(f.condition, filler) }),
    })),
  };
  const text = write(masked);
  assertAnonymous(text);
  return { model: masked, text, names };
}

const SYNTAX = new Set(
  (
    'bpmn-beta LR RL TB TD BT pool lane group start intermediate throw boundary end message timer ' +
    'error escalation cancel compensation conditional link signal terminate multiple ' +
    'parallel-multiple task subprocess call user service receive send manual script rule xor and ' +
    'or event-gateway complex data data-input data-output data-collection data-store note marker ' +
    'loop parallel sequential ad-hoc none calls process state members kind event transaction ' +
    'instantiate true false interrupting default condition label initiating non-initiating ' +
    'direction both'
  ).split(' ')
);

/**
 * Refuses a text that holds anything but syntax, numbered ids and filler. A second look at what
 * `anonymise` wrote, sharing none of its code: no diagram leaves without passing it.
 */
export function assertAnonymous(text) {
  const bare = text.replace(/"([^\n"]*)"/g, (_, quoted) => {
    // Spaces, zeros and one letter, in either case.
    const letters = new Set(quoted.toLowerCase().replace(/[ 0]/g, ''));
    if (!/^[ 0A-Za-z]*$/.test(quoted) || letters.size > 1) {
      throw new Error('a text is not anonymous');
    }
    return ' ';
  });
  for (const word of bare.match(/[^\s,:@[\]{}]+/g) ?? []) {
    if (
      !SYNTAX.has(word) &&
      !/^[a-z]\d+_*$/.test(word) &&
      !/^(?:-->|-\.->|\.\.>|\.{3})$/.test(word)
    ) {
      throw new Error('the diagram is not anonymous');
    }
  }
}
