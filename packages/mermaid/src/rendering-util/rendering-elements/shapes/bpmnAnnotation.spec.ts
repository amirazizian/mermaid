import { describe, expect, it } from 'vitest';
import type { Node } from '../../types.js';
import { turnBracketsToTheirElements, wrappingWidthOf } from './bpmnAnnotation.js';

describe('wrappingWidthOf', () => {
  it('keeps a short note as narrow as it was, and gives a long one more width, up to a limit', () => {
    expect(wrappingWidthOf(undefined)).toBe(160);
    expect(wrappingWidthOf('Stock checked nightly')).toBe(160);
    const long = wrappingWidthOf('word '.repeat(40));
    expect(long).toBeGreaterThan(200);
    expect(long).toBeLessThan(360);
    expect(wrappingWidthOf('word '.repeat(500))).toBe(360);
  });
});

describe('turnBracketsToTheirElements', () => {
  const drawn = () => {
    const root = document.createElement('div');
    root.innerHTML = `<svg><g class="node" id="d-n1"><g class="bpmn-annotation-body" data-face="left"><path class="bpmn-annotation-bracket" d="old"></path></g><g class="label" transform="translate(-36,-12)"></g></g></svg>`;
    return root;
  };
  const note = (face: string) =>
    [
      { id: 'n1', domId: 'd-n1', width: 100, height: 60, metadata: { attachFace: face } },
    ] as unknown as Node[];

  it('redraws the bracket and moves the text where the layout turned a note', () => {
    const root = drawn();
    turnBracketsToTheirElements(root, note('right'));
    expect(root.querySelector('path')!.getAttribute('d')).toBe('M44,-30 h6 V30 h-6');
    expect(root.querySelector('.label')!.getAttribute('transform')).toBe('translate(-42,-12)');
  });

  it('leaves a note that was not turned as it is', () => {
    const root = drawn();
    const before = root.innerHTML;
    turnBracketsToTheirElements(root, note('left'));
    expect(root.innerHTML).toBe(before);
  });
});
