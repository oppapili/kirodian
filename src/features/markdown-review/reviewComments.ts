/** A comment on a selection in a rendered note. Lines are 1-indexed and cover the rendered block. */
export interface ReviewComment {
  id: number;
  notePath: string;
  lineStart: number;
  lineEnd: number;
  selectedText: string;
  comment: string;
}

export type ReviewCommentDraft = Omit<ReviewComment, 'id'>;

/** Obsidian section info: 0-indexed, as `MarkdownPostProcessorContext.getSectionInfo` reports it. */
export interface SectionLines {
  lineStart: number;
  lineEnd: number;
}

const MAX_QUOTE_CHARS = 500;

/** Collapses whitespace and cuts long text so the message stays short. */
export function compactSelectedText(text: string, max = MAX_QUOTE_CHARS): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

/** The 1-indexed line range covering both sections of a selection, in either order. */
export function mergeSectionRanges(a: SectionLines, b: SectionLines): { lineStart: number; lineEnd: number } {
  return {
    lineStart: Math.min(a.lineStart, b.lineStart) + 1,
    lineEnd: Math.max(a.lineEnd, b.lineEnd) + 1,
  };
}

/** Builds the single message sent for a list of comments. */
export function buildReviewMessage(comments: readonly ReviewComment[]): string {
  const lines = [
    `Review comments (${comments.length}). Line ranges are approximate: they cover the rendered block of the selection.`,
  ];
  comments.forEach((c, index) => {
    const range = c.lineStart === c.lineEnd ? `L${c.lineStart}` : `L${c.lineStart}-${c.lineEnd}`;
    lines.push(`${index + 1}. ${c.notePath} ${range}`, `> ${compactSelectedText(c.selectedText)}`, `Comment: ${c.comment}`);
  });
  return lines.join('\n');
}

/** Comments queued for one review. Kept in memory only; it is not tied to a conversation. */
export class ReviewStore {
  private comments: ReviewComment[] = [];
  private nextId = 1;
  private listeners = new Set<() => void>();

  list(): readonly ReviewComment[] {
    return this.comments;
  }

  add(draft: ReviewCommentDraft): ReviewComment {
    const comment = { ...draft, id: this.nextId++ };
    this.comments = [...this.comments, comment];
    this.#notify();
    return comment;
  }

  update(id: number, comment: string): void {
    this.comments = this.comments.map(c => (c.id === id ? { ...c, comment } : c));
    this.#notify();
  }

  remove(id: number): void {
    this.comments = this.comments.filter(c => c.id !== id);
    this.#notify();
  }

  clear(): void {
    this.comments = [];
    this.#notify();
  }

  /** Returns an unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  #notify(): void {
    for (const listener of this.listeners) listener();
  }
}

export interface ReviewSendPlan {
  /** Null when no comment may be sent. */
  message: string | null;
  excludedPaths: string[];
}

/** Drops comments on notes with an Excluded tag and builds the message from the rest. */
export function prepareReviewSend(
  comments: readonly ReviewComment[],
  isExcluded: (notePath: string) => boolean,
): ReviewSendPlan {
  const sendable = comments.filter(c => !isExcluded(c.notePath));
  const excludedPaths = [...new Set(comments.filter(c => isExcluded(c.notePath)).map(c => c.notePath))];
  return { message: sendable.length ? buildReviewMessage(sendable) : null, excludedPaths };
}
