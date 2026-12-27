import {
  buildReviewMessage,
  compactSelectedText,
  mergeSectionRanges,
  prepareReviewSend,
  ReviewStore,
} from '@/features/markdown-review/reviewComments';

describe('compactSelectedText', () => {
  it('should collapse whitespace and line breaks into single spaces', () => {
    expect(compactSelectedText('  a\n\n b\t c  ')).toBe('a b c');
  });

  it('should cut text longer than the limit and mark the cut', () => {
    expect(compactSelectedText('x'.repeat(600), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});

describe('mergeSectionRanges', () => {
  it('should return 1-indexed lines spanning both sections', () => {
    expect(mergeSectionRanges({ lineStart: 2, lineEnd: 3 }, { lineStart: 7, lineEnd: 9 }))
      .toEqual({ lineStart: 3, lineEnd: 10 });
  });

  it('should order the sections when the selection runs backwards', () => {
    expect(mergeSectionRanges({ lineStart: 7, lineEnd: 9 }, { lineStart: 2, lineEnd: 3 }))
      .toEqual({ lineStart: 3, lineEnd: 10 });
  });
});

describe('buildReviewMessage', () => {
  it('should list each comment with path, line range, selected text and comment', () => {
    const message = buildReviewMessage([
      { id: 1, notePath: 'a.md', lineStart: 3, lineEnd: 5, selectedText: 'foo\nbar', comment: 'fix this' },
      { id: 2, notePath: 'b/c.md', lineStart: 8, lineEnd: 8, selectedText: 'baz', comment: 'drop it' },
    ]);
    expect(message).toBe([
      'Review comments (2). Line ranges are approximate: they cover the rendered block of the selection.',
      '1. a.md L3-5',
      '> foo bar',
      'Comment: fix this',
      '2. b/c.md L8',
      '> baz',
      'Comment: drop it',
    ].join('\n'));
  });
});

describe('ReviewStore', () => {
  const draft = { notePath: 'a.md', lineStart: 1, lineEnd: 2, selectedText: 't', comment: 'c' };

  it('should give each added comment a distinct id', () => {
    const store = new ReviewStore();
    store.add(draft);
    store.add(draft);
    expect(new Set(store.list().map(c => c.id)).size).toBe(2);
  });

  it('should change only the comment text on update', () => {
    const store = new ReviewStore();
    const { id } = store.add(draft);
    store.update(id, 'new');
    expect(store.list()[0]).toMatchObject({ notePath: 'a.md', comment: 'new' });
  });

  it('should remove one comment by id', () => {
    const store = new ReviewStore();
    const { id } = store.add(draft);
    store.add(draft);
    store.remove(id);
    expect(store.list().map(c => c.id)).not.toContain(id);
  });

  it('should notify listeners on change', () => {
    const store = new ReviewStore();
    const listener = vi.fn();
    store.onChange(listener);
    store.add(draft);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('prepareReviewSend', () => {
  const draft = { lineStart: 1, lineEnd: 1, selectedText: 't', comment: 'c' };

  it('should leave notes with an Excluded tag out of the message and name them', () => {
    const store = new ReviewStore();
    store.add({ ...draft, notePath: 'secret.md' });
    store.add({ ...draft, notePath: 'open.md' });
    const result = prepareReviewSend(store.list(), path => path === 'secret.md');
    expect(result.excludedPaths).toEqual(['secret.md']);
    expect(result.message).toContain('open.md');
    expect(result.message).not.toContain('secret.md');
  });

  it('should return no message when every comment is excluded', () => {
    const store = new ReviewStore();
    store.add({ ...draft, notePath: 'secret.md' });
    expect(prepareReviewSend(store.list(), () => true).message).toBeNull();
  });
});
