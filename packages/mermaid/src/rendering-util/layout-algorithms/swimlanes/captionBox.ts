/**
 * What a node says of the caption it writes outside its shape, and the box that caption is drawn
 * in. Kept apart from the pass that places captions, so that the passes that only need to keep
 * clear of a caption can read it without taking in that pass.
 */
import type { Node } from '../../types.js';
import { rectFromCenterSize } from './direction/geometry.js';
import type { RectBounds } from './direction/geometry.js';

export type CaptionPlace =
  | 'below'
  | 'above'
  | 'right'
  | 'left'
  | 'below-right'
  | 'below-left'
  | 'above-right'
  | 'above-left';

/** What a node says of its caption: its size, and how far under the node's middle it is drawn. */
interface CaptionSize {
  width: number;
  height: number;
  y: number;
}

/** Where the layout placed a caption: its middle, measured from the node's, and the place's name. */
export interface CaptionAt {
  x: number;
  y: number;
  place: CaptionPlace;
}

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The caption a node writes outside its shape, if it writes one. */
export function captionSizeOf(node: Node | undefined): CaptionSize | undefined {
  const caption = node?.metadata?.caption as Partial<CaptionSize> | undefined;
  return caption &&
    isNumber(caption.width) &&
    isNumber(caption.height) &&
    isNumber(caption.y) &&
    caption.width > 0 &&
    caption.height > 0 &&
    isNumber(node?.x) &&
    isNumber(node?.y)
    ? (caption as CaptionSize)
    : undefined;
}

/**
 * The box a node's caption is drawn in: where the layout placed it, or under the shape where the
 * shape writes it. Undefined for a node that writes no caption outside its shape.
 */
export function captionBoxOf(node: Node | undefined): RectBounds | undefined {
  const caption = captionSizeOf(node);
  if (!caption) {
    return undefined;
  }
  const at = node!.metadata?.captionAt as CaptionAt | undefined;
  const dx = at ? at.x : 0;
  const dy = at ? at.y : caption.y;
  return rectFromCenterSize(node!.x! + dx, node!.y! + dy, caption.width, caption.height);
}
