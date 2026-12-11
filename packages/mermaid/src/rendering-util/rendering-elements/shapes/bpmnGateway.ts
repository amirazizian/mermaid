import type { D3Selection } from '../../../types.js';
import type { Node } from '../../types.js';
import { labelHelper, getNodeClasses } from './util.js';
import { styles2String } from './handDrawnShapeStyles.js';
import {
  appendGlyph,
  captionRoomWidth,
  faceCentreIntersect,
  GATEWAY_SIZE,
  onDiamondOutline,
  ICON_SIZE,
  LABEL_GAP,
  fitWrappedLabel,
  positionLabelBelow,
  reserveBounds,
  type BpmnNode,
} from './bpmnShapeCore.js';

export async function bpmnGateway<T extends SVGGraphicsElement>(
  parent: D3Selection<T>,
  node: Node
): Promise<D3Selection<SVGGElement>> {
  const gatewayNode = node as BpmnNode;
  const { labelStyles, nodeStyles } = styles2String(node);
  node.labelStyle = labelStyles;
  const half = GATEWAY_SIZE / 2;

  const {
    shapeSvg,
    bbox: measured,
    label,
  } = await labelHelper(parent, node, getNodeClasses(node, 'bpmn-gateway'));
  const bbox = fitWrappedLabel(label, measured);

  const glyphGroup = shapeSvg.insert('g', ':first-child').attr('class', 'bpmn-gateway-body');
  glyphGroup
    .append('polygon')
    .attr('class', 'bpmn-gateway-diamond')
    .attr('points', `0,${-half} ${half},0 0,${half} ${-half},0`)
    .attr('style', nodeStyles);
  await appendGlyph(glyphGroup, gatewayNode.icon, ICON_SIZE + 2);

  const hasLabel = bbox.height > 0 && Boolean(node.label);
  const captionBand = hasLabel ? LABEL_GAP + bbox.height : 0;
  const totalHeight = GATEWAY_SIZE + 2 * captionBand;
  const totalWidth = hasLabel
    ? captionRoomWidth(node, GATEWAY_SIZE, measured.width, bbox.width)
    : GATEWAY_SIZE;

  if (hasLabel) {
    positionLabelBelow(label, bbox, half + LABEL_GAP + bbox.height / 2, node);
  }

  reserveBounds(shapeSvg, node, totalWidth, totalHeight, {
    width: GATEWAY_SIZE,
    height: GATEWAY_SIZE,
  });

  node.intersect = function (point) {
    // A line the layout ends on the outline, on a slanted side as at a vertex, stays where it is.
    return onDiamondOutline(node, GATEWAY_SIZE, GATEWAY_SIZE, point)
      ? { x: point.x, y: point.y }
      : faceCentreIntersect(node, GATEWAY_SIZE, GATEWAY_SIZE, point);
  };

  return shapeSvg;
}
