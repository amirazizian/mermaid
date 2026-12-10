import type { D3Selection } from '../../../types.js';
import type { Node } from '../../types.js';
import { labelHelper, getNodeClasses } from './util.js';
import { styles2String } from './handDrawnShapeStyles.js';
import { faceProjectIntersect, reserveBounds } from './bpmnShapeCore.js';

/** How far the bracket's ends reach along the text. */
const BRACKET = 6;

const faceOf = (node: Node) => (node.metadata?.attachFace === 'right' ? 'right' : 'left');

const bracketPath = (width: number, height: number, face: 'left' | 'right') =>
  face === 'right'
    ? `M${width / 2 - BRACKET},${-height / 2} h${BRACKET} V${height / 2} h${-BRACKET}`
    : `M${-width / 2 + BRACKET},${-height / 2} h${-BRACKET} V${height / 2} h${BRACKET}`;

/**
 * Draws the bracket of each note on the side the layout turned to its element. Notes are drawn
 * before they are laid out, as the layout needs their size.
 */
export function turnBracketsToTheirElements(
  root: Element | null | undefined,
  nodes: readonly Node[]
): void {
  const byDomId = new Map(nodes.filter((n) => n.domId).map((n) => [n.domId!, n]));
  for (const body of root?.querySelectorAll<SVGGElement>('g.bpmn-annotation-body') ?? []) {
    const element = body.closest('g.node');
    const node = element ? byDomId.get(element.id) : undefined;
    if (!node?.width || !node.height || body.dataset.face === faceOf(node)) {
      continue;
    }
    const face = faceOf(node);
    body
      .querySelector('.bpmn-annotation-bracket')
      ?.setAttribute('d', bracketPath(node.width, node.height, face));
    const label = element!.querySelector(':scope > g.label');
    const at = /translate\(\s*([\d.e-]+)[\s,]+([\d.e-]+)/.exec(
      label?.getAttribute('transform') ?? ''
    );
    if (label && at) {
      const shift = face === 'right' ? -BRACKET : BRACKET;
      label.setAttribute('transform', `translate(${Number(at[1]) + shift},${at[2]})`);
    }
    body.dataset.face = face;
  }
}

const NARROWEST = 160;
const WIDEST = 360;
/** The room a letter takes, its share of a line's height included, and how wide a note is to be. */
const LETTER_AREA = 8 * 24;
const WIDTH_TO_HEIGHT = 1.8;

/** Wraps a long text wider, so that a note does not become a tall column beside its element. */
export const wrappingWidthOf = (text: string | undefined): number =>
  Math.round(
    Math.min(
      WIDEST,
      Math.max(NARROWEST, Math.sqrt((text?.length ?? 0) * LETTER_AREA * WIDTH_TO_HEIGHT))
    )
  );

export async function bpmnAnnotation<T extends SVGGraphicsElement>(
  parent: D3Selection<T>,
  node: Node
): Promise<D3Selection<SVGGElement>> {
  const { labelStyles } = styles2String(node);
  node.labelStyle = labelStyles;
  node.wrappingWidth = wrappingWidthOf(node.label);

  const { shapeSvg, bbox, label } = await labelHelper(
    parent,
    node,
    getNodeClasses(node, 'bpmn-annotation')
  );

  const padding = 8;
  const height = Math.max(28, bbox.height + padding * 2);
  const width = bbox.width + padding * 2 + BRACKET;

  const body = shapeSvg.insert('g', ':first-child').attr('class', 'bpmn-annotation-body');
  body
    .append('path')
    .attr('class', 'bpmn-annotation-bracket')
    .attr('d', bracketPath(width, height, faceOf(node)));

  const textLeft = -width / 2 + padding + (faceOf(node) === 'right' ? 0 : BRACKET);
  label.attr(
    'transform',
    `translate(${textLeft - (bbox.x ?? 0) + (bbox.left ?? 0)},${-bbox.height / 2 - ((bbox.y ?? 0) - (bbox.top ?? 0))})`
  );
  body.attr('data-face', faceOf(node));

  reserveBounds(shapeSvg, node, width, height);
  node.intersect = function (point) {
    // Read when the line is drawn: the layout may have turned the note to its element.
    return faceProjectIntersect(node, width, height, point, faceOf(node));
  };
  return shapeSvg;
}
