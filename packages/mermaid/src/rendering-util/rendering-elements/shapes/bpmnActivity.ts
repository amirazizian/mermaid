import type { D3Selection } from '../../../types.js';
import type { Node } from '../../types.js';
import { labelHelper, getNodeClasses, updateNodeBounds } from './util.js';
import { styles2String } from './handDrawnShapeStyles.js';
import {
  ACTIVITY_HEIGHT,
  ACTIVITY_WIDTH,
  EVENT_DIAMETER,
  faceProjectIntersect,
  glyphSvg,
  ICON_SIZE,
  positionLabelBelow,
  type BpmnNode,
} from './bpmnShapeCore.js';

/** The room between an activity's name and the boundary events on its border. */
const BOUNDARY_GAP = 4;

export async function bpmnActivity<T extends SVGGraphicsElement>(
  parent: D3Selection<T>,
  node: Node
): Promise<D3Selection<SVGGElement>> {
  const activityNode = node as BpmnNode;
  const { labelStyles, nodeStyles } = styles2String(node);
  node.labelStyle = labelStyles;

  const { shapeSvg, bbox, label } = await labelHelper(
    parent,
    node,
    getNodeClasses(node, 'bpmn-activity')
  );

  const markers = activityNode.markers ?? [];
  const icon = activityNode.icon;
  // Boundary events stand on the border, half inside the activity, on the side their flows
  // leave by, which is not known yet: the name keeps clear of a band along every side, or an
  // event would cover a line of it. The markers stay above an event on the bottom border.
  const boundaryRoom = node.metadata?.boundaryEvents ? EVENT_DIAMETER / 2 + BOUNDARY_GAP : 0;
  const topInset = Math.max(icon ? ICON_SIZE + 6 : 10, boundaryRoom);
  const bottomInset = boundaryRoom + (markers.length > 0 ? ICON_SIZE + 4 : boundaryRoom ? 0 : 10);
  const width = Math.max(ACTIVITY_WIDTH, bbox.width + Math.max(16, 2 * boundaryRoom));
  const height = Math.max(ACTIVITY_HEIGHT, bbox.height + topInset + bottomInset);

  const body = shapeSvg.insert('g', ':first-child').attr('class', 'bpmn-activity-body');
  body
    .append('rect')
    .attr('class', 'bpmn-activity-rect')
    .attr('x', -width / 2)
    .attr('y', -height / 2)
    .attr('width', width)
    .attr('height', height)
    .attr('rx', 10)
    .attr('ry', 10)
    .attr('style', nodeStyles);

  // A transaction is drawn with a double border.
  if (node.metadata?.frameBorder === 'double') {
    const gap = 3;
    body
      .append('rect')
      .attr('class', 'bpmn-activity-frame-inner')
      .attr('x', -width / 2 + gap)
      .attr('y', -height / 2 + gap)
      .attr('width', width - 2 * gap)
      .attr('height', height - 2 * gap)
      .attr('rx', 10 - gap)
      .attr('ry', 10 - gap);
  }

  if (icon) {
    const corner = body.append('g').attr('class', 'bpmn-activity-icon');
    corner.html(`<g>${await glyphSvg(icon, ICON_SIZE)}</g>`);
    corner.attr('transform', `translate(${-width / 2 + 6}, ${-height / 2 + 6})`);
  }

  if (markers.length > 0) {
    const markerRow = body.append('g').attr('class', 'bpmn-activity-markers');
    const step = ICON_SIZE - 2;
    const rowWidth = markers.length * step;
    for (const [index, marker] of markers.entries()) {
      const cell = markerRow.append('g');
      cell.html(`<g>${await glyphSvg(marker, step)}</g>`);
      cell.attr('transform', `translate(${-rowWidth / 2 + index * step}, 0)`);
    }
    markerRow.attr('transform', `translate(0, ${height / 2 - step - 3 - boundaryRoom})`);
  }

  if (bbox.height > 0) {
    const bandTop = -height / 2 + topInset;
    const bandBottom = height / 2 - bottomInset;
    positionLabelBelow(label, bbox, (bandTop + bandBottom) / 2);
  }

  updateNodeBounds(node, body);
  node.intersect = function (point) {
    return faceProjectIntersect(node, width, height, point);
  };

  return shapeSvg;
}
