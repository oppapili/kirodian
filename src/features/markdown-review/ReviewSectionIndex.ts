import type { MarkdownPostProcessorContext } from 'obsidian';

import { mergeSectionRanges, type ReviewCommentDraft } from './reviewComments';

/**
 * Remembers which rendered section element belongs to which note, through the public
 * `registerMarkdownPostProcessor` context, so a reading-mode selection maps to source lines
 * without reading Obsidian's internal DOM structure.
 */
export class ReviewSectionIndex {
  private readonly contexts = new WeakMap<Node, MarkdownPostProcessorContext>();

  /** Pass to `registerMarkdownPostProcessor`. */
  readonly postProcessor = (el: HTMLElement, ctx: MarkdownPostProcessorContext): void => {
    this.contexts.set(el, ctx);
  };

  /**
   * Locates a selection. The line range is the whole rendered block(s) holding it, not the exact
   * lines (shortcut: Obsidian reports sections, not characters; refine by matching text if needed).
   * Null when an end is outside any known section or the ends belong to different notes.
   */
  locate(range: Range): Pick<ReviewCommentDraft, 'notePath' | 'lineStart' | 'lineEnd'> | null {
    const start = this.#sectionOf(range.startContainer);
    const end = this.#sectionOf(range.endContainer);
    if (!start || !end || start.ctx.sourcePath !== end.ctx.sourcePath) return null;
    const startInfo = start.ctx.getSectionInfo(start.el);
    const endInfo = end.ctx.getSectionInfo(end.el);
    if (!startInfo || !endInfo) return null;
    return { notePath: start.ctx.sourcePath, ...mergeSectionRanges(startInfo, endInfo) };
  }

  #sectionOf(node: Node): { el: HTMLElement; ctx: MarkdownPostProcessorContext } | null {
    for (let current: Node | null = node; current; current = current.parentNode) {
      const ctx = this.contexts.get(current);
      if (ctx) return { el: current as HTMLElement, ctx };
    }
    return null;
  }
}
