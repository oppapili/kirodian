import {
  BACKLINK_CONTEXT_DEFAULT_LIMIT,
  collectBacklinkContext,
  formatBacklinkContext,
  normalizeBacklinkContextLimit,
  type ResolvedLinks,
} from '@/core/prompt/BacklinkContext';
import { appendExecutionContext, extractUserDisplayContent, extractUserQuery } from '@/core/prompt/promptContext';

const links: ResolvedLinks = {
  'b.md': { 'a.md': 1, 'x.md': 2 },
  'a.md': { 'a.md': 1, 'c.md': 1, 'z.md': 3 },
  'c.md': { 'a.md': 1 },
  'd.md': { 'x.md': 1 },
};

describe('collectBacklinkContext', () => {
  it('should leave out excluded paths from both lists and from the counts', () => {
    const result = collectBacklinkContext(links, 'a.md', 20, path => path === 'b.md' || path === 'z.md');
    expect(result).toMatchObject({
      backlinks: ['c.md'], backlinkCount: 1, outgoingLinks: ['c.md'], outgoingCount: 1,
    });
  });

  it('should return null when every linked path is excluded', () => {
    expect(collectBacklinkContext(links, 'a.md', 20, () => true)).toBeNull();
  });

  it('should list the notes whose resolved links point at the note', () => {
    expect(collectBacklinkContext(links, 'a.md', 20)?.backlinks).toEqual(['b.md', 'c.md']);
  });

  it('should list the notes the note links to', () => {
    expect(collectBacklinkContext(links, 'a.md', 20)?.outgoingLinks).toEqual(['c.md', 'z.md']);
  });

  it('should skip a link from the note to itself in both lists', () => {
    const result = collectBacklinkContext(links, 'a.md', 20);
    expect([...(result?.backlinks ?? []), ...(result?.outgoingLinks ?? [])]).not.toContain('a.md');
  });

  it('should not read unresolved links', () => {
    expect(collectBacklinkContext({ 'a.md': {} }, 'a.md', 20)).toBeNull();
  });

  it('should sort paths in code point order whatever the input order', () => {
    const shuffled: ResolvedLinks = { 'z.md': { 'a.md': 1 }, 'B.md': { 'a.md': 1 }, 'm.md': { 'a.md': 1 } };
    expect(collectBacklinkContext(shuffled, 'a.md', 20)?.backlinks).toEqual(['B.md', 'm.md', 'z.md']);
  });

  it('should list at most the limit, keeping the first paths in order', () => {
    expect(collectBacklinkContext(links, 'a.md', 1)?.backlinks).toEqual(['b.md']);
  });

  it('should count the links beyond the limit', () => {
    expect(collectBacklinkContext(links, 'a.md', 1)?.backlinkCount).toBe(2);
  });

  it('should count outgoing links beyond the limit', () => {
    expect(collectBacklinkContext(links, 'a.md', 1)?.outgoingCount).toBe(2);
  });

  it.each(['folder', 'image.png', 'board.canvas'])('should add nothing for %s', (path) => {
    expect(collectBacklinkContext({ 'n.md': { [path]: 1 }, [path]: { 'n.md': 1 } }, path, 20)).toBeNull();
  });

  it('should add nothing for a note without links', () => {
    expect(collectBacklinkContext(links, 'lonely.md', 20)).toBeNull();
  });

  it('should fall back to the default limit for an invalid limit', () => {
    const many: ResolvedLinks = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`n${String(index).padStart(2, '0')}.md`, { 'a.md': 1 }]),
    );
    expect(collectBacklinkContext(many, 'a.md', Number.NaN)?.backlinks).toHaveLength(BACKLINK_CONTEXT_DEFAULT_LIMIT);
  });

  it('should scan 10,000 notes in well under a second', () => {
    const vault: ResolvedLinks = Object.fromEntries(
      Array.from({ length: 10_000 }, (_, index) => [
        `n/${index}.md`,
        Object.fromEntries(Array.from({ length: 10 }, (_, link) => [`n/${(index * 7 + link) % 10_000}.md`, 1])),
      ]),
    );
    const start = performance.now();
    collectBacklinkContext(vault, 'n/5.md', 20);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('normalizeBacklinkContextLimit', () => {
  it.each([0, 101, 1.5, '20', null, undefined])('should reject %s', (value) => {
    expect(normalizeBacklinkContextLimit(value)).toBe(BACKLINK_CONTEXT_DEFAULT_LIMIT);
  });

  it.each([1, 50, 100])('should keep %s', (value) => {
    expect(normalizeBacklinkContextLimit(value)).toBe(value);
  });
});

describe('formatBacklinkContext', () => {
  it('should write counts and link paths inside backlink_context', () => {
    expect(formatBacklinkContext(collectBacklinkContext(links, 'a.md', 1)!)).toBe([
      '<backlink_context path="a.md">',
      '<backlinks count="2">',
      '<link path="b.md" />',
      '</backlinks>',
      '<outgoing_links count="2">',
      '<link path="c.md" />',
      '</outgoing_links>',
      '</backlink_context>',
    ].join('\n'));
  });

  it('should escape quotes, angle brackets and ampersands in paths', () => {
    const context = collectBacklinkContext({ 'a "b" <c> & d.md': { 'n.md': 1 } }, 'n.md', 20)!;
    expect(formatBacklinkContext(context)).toContain('<link path="a &quot;b&quot; &lt;c&gt; &amp; d.md" />');
  });

  it('should escape the note path', () => {
    const context = collectBacklinkContext({ 'x.md': { 'a&b.md': 1 } }, 'a&b.md', 20)!;
    expect(formatBacklinkContext(context)).toContain('<backlink_context path="a&amp;b.md">');
  });
});

describe('appendExecutionContext with backlink context', () => {
  const backlinkContext = collectBacklinkContext(links, 'a.md', 20)!;

  it('should put backlink_context right after linked_content', () => {
    const prompt = appendExecutionContext('Hi', { linkedContent: { path: 'a.md' }, backlinkContext });
    expect(prompt.startsWith('Hi\n\n<linked_content path="a.md" />\n\n<backlink_context path="a.md">')).toBe(true);
  });

  it('should add nothing without a captured backlink context', () => {
    expect(appendExecutionContext('Hi', { linkedContent: { path: 'a.md' } })).toBe('Hi\n\n<linked_content path="a.md" />');
  });

  it('should keep the tag out of the displayed message', () => {
    const prompt = appendExecutionContext('Hi', { backlinkContext });
    expect(extractUserDisplayContent(prompt)).toBe('Hi');
  });

  it('should strip the tag when the query is extracted without a context boundary', () => {
    expect(extractUserQuery(`${formatBacklinkContext(backlinkContext)}\nHi`)).toBe('Hi');
  });
});
