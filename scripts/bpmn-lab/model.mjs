/**
 * Reads `bpmn-beta` text into the parser's own model, and writes a model back as text.
 *
 * The writer is an allowlist: it writes the fields below and nothing else, so comments, titles,
 * accessibility texts, front matter and directives of the source never reach its output.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let parser;

/** Loads the diagram's parser from the TypeScript sources; call once before `parse`. */
export async function loadParser() {
  if (!parser) {
    const { tsImport } = await import('tsx/esm/api');
    const file = path.resolve(
      here,
      '../../packages/mermaid/src/diagrams/bpmn/parser/bpmn.parser.ts'
    );
    ({ parseBpmn: parser } = await tsImport(pathToFileURL(file).href, import.meta.url));
  }
}

/** Uses a parser that is loaded already, as the tests do. */
export const useParser = (parseBpmn) => {
  parser = parseBpmn;
};

/** The text without front matter and directives, which mermaid takes out before parsing. */
const bodyOf = (text) =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*-{3}[^\S\n]*\n.*?\n\s*-{3}[^\S\n]*\n+/s, '')
    .replace(/%%{.*?}%%/gs, '');

/** Parses a diagram; throws the parser's error. Generated ids are ones the text could write. */
export function parse(text) {
  const { direction, nodes, flows } = parser(bodyOf(text));
  return structuredClone({ direction, nodes, flows });
}

export const readModel = async (file) => parse(await readFile(file, 'utf8'));

const quote = (text) => `"${String(text).replace(/[\n\r"\\]/g, "'")}"`;

function nodeAttributes(node) {
  const out = [];
  const markers = [
    node.loop,
    node.adHoc && 'ad-hoc',
    node.compensation && 'compensation',
    node.unmarked && 'none',
  ].filter(Boolean);
  if (markers.length) {
    out.push(`marker: ${markers.length > 1 ? `[${markers.join(', ')}]` : markers[0]}`);
  }
  if (node.callsProcess) {
    out.push('calls: process');
  }
  if (node.state) {
    out.push(`state: ${quote(node.state)}`);
  }
  if (node.multiple) {
    out.push('multiple: true');
  }
  if (node.members) {
    out.push(`members: [${node.members.join(', ')}]`);
  }
  if (node.subprocessKind) {
    out.push(`kind: ${node.subprocessKind}`);
  }
  if (node.instantiate) {
    out.push(`instantiate: ${node.instantiate === 'parallel' ? 'parallel' : 'true'}`);
  }
  if (node.nonInterrupting) {
    out.push('interrupting: false');
  }
  return out.length ? ` @{ ${out.join(', ')} }` : '';
}

function nodeLine(node) {
  const q = node.qualifier;
  const head =
    node.kind === 'event'
      ? [node.keyword, q]
      : node.kind === 'data'
        ? [q ? `data-${q}` : 'data']
        : [q, node.keyword];
  // An element without a label shows its id, so the label is always written out.
  const label = node.label ? ` ${quote(node.label)}` : '';
  return `${head.filter(Boolean).join(' ')} ${node.id}${label}${nodeAttributes(node)}`;
}

const ARROWS = { sequence: '-->', message: '-.->' };

function flowLines(flow, index, taken) {
  const attributes = [];
  if (flow.isDefault) {
    attributes.push('default: true');
  }
  if (flow.condition !== undefined) {
    attributes.push(`condition: ${quote(flow.condition)}`);
  }
  if (flow.label !== undefined) {
    attributes.push(`label: ${quote(flow.label)}`);
  }
  if (flow.message) {
    attributes.push(`message: ${flow.message}`);
  }
  if (flow.bidirectional) {
    attributes.push('direction: both');
  }
  const arrow = ARROWS[flow.kind] ?? (flow.directed && !flow.bidirectional ? '..>' : '...');
  if (!attributes.length) {
    return [`  ${flow.from} ${arrow} ${flow.to}`];
  }
  let id = `f${index + 1}`;
  while (taken.has(id)) {
    id += '_';
  }
  return [`  ${flow.from} ${id}@${arrow} ${flow.to}`, `  ${id}@{ ${attributes.join(', ')} }`];
}

/** Writes a model as `bpmn-beta` text: elements in their order, then flows in theirs. */
export function write(model) {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const depth = (n) => (n.parentId && byId.has(n.parentId) ? 1 + depth(byId.get(n.parentId)) : 1);
  const lines = [`bpmn-beta ${model.direction || 'LR'}`];
  for (const node of model.nodes) {
    lines.push('  '.repeat(depth(node)) + nodeLine(node));
  }
  const taken = new Set(byId.keys());
  for (const [i, flow] of model.flows.entries()) {
    lines.push(...flowLines(flow, i, taken));
  }
  return lines.join('\n') + '\n';
}

/** Gives every element a new id, `idOf(node, index)`, wherever it is named. */
export function renameIds(model, idOf) {
  const names = new Map(model.nodes.map((n, i) => [n.id, idOf(n, i)]));
  const to = (id) => names.get(id);
  const renamed = {
    direction: model.direction,
    nodes: model.nodes.map((n) => ({
      ...n,
      id: to(n.id),
      ...(n.parentId ? { parentId: to(n.parentId) } : {}),
      ...(n.members ? { members: n.members.map(to) } : {}),
    })),
    flows: model.flows.map((f) => ({ ...f, from: to(f.from), to: to(f.to) })),
  };
  return { model: renamed, names };
}

/**
 * The DOM ids (less the svg's) of the shapes a flow may be drawn to for an element: its own, and
 * the expanded sub-processes around it, at whose border a flow from outside ends. An element in
 * an expanded sub-process is drawn with the id `${subprocess}-${id}`.
 */
export function domIds(model) {
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const isExpanded = new Set(
    model.nodes
      .filter((n) => n.keyword !== 'boundary' && byId.get(n.parentId)?.keyword === 'subprocess')
      .map((n) => n.parentId)
  );
  const framesOf = (id) => {
    const frames = [];
    let node = byId.get(id);
    if (node?.keyword === 'boundary') {
      node = byId.get(node.parentId);
    }
    for (let p = node?.parentId; p; p = byId.get(p)?.parentId) {
      if (isExpanded.has(p)) {
        frames.push(p);
      }
    }
    return frames;
  };
  const domId = (id) => {
    const [frame] = framesOf(id);
    return frame ? `${frame}-${id}` : id;
  };
  return { domId, framesOf };
}

/** What `measure` is told of each flow's ends. */
export function flowEnds(model) {
  const { domId, framesOf } = domIds(model);
  return model.flows.map((flow) => {
    const shared = new Set(framesOf(flow.to));
    const outer = (id, other) => framesOf(id).filter((f) => !other.has(f));
    const to = outer(flow.to, new Set(framesOf(flow.from)));
    const from = outer(flow.from, shared);
    return {
      from: [domId(flow.from), ...from.map(domId)],
      to: [domId(flow.to), ...to.map(domId)],
    };
  });
}
