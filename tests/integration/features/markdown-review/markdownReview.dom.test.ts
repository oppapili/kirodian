/** @vitest-environment jsdom */
import { vaultFile } from '@test/helpers/vaultEntries';
import { fireEvent, within } from '@testing-library/dom';
import { App, type Command, type MarkdownPostProcessorContext, MarkdownView, Notice, WorkspaceLeaf } from 'obsidian';

import type { FeatureHost } from '@/features/FeatureHost';
import { createMarkdownReview } from '@/features/markdown-review/markdownReviewCommands';

const SECTIONS: Record<string, { lineStart: number; lineEnd: number }> = {
  intro: { lineStart: 0, lineEnd: 1 },
  body: { lineStart: 3, lineEnd: 5 },
};

function setup(options: { excludedTags?: string[]; tags?: string[]; appended?: boolean } = {}) {
  const app = new App();
  const file = vaultFile('notes/a.md');
  vi.spyOn(app.vault, 'getAbstractFileByPath').mockReturnValue(file);
  vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue({
    tags: (options.tags ?? []).map(tag => ({ tag, position: {} as never })),
  });
  const view = Object.assign(new MarkdownView(new WorkspaceLeaf()), { file, getMode: () => 'preview' as const });
  document.body.appendChild(view.containerEl);
  Object.assign(app.workspace, { getActiveViewOfType: () => view });
  const appended: string[] = [];
  const review = createMarkdownReview({
    host: { app, settings: { excludedTags: options.excludedTags ?? [] } } as unknown as FeatureHost,
    appendToChatInput: text => { appended.push(text); return options.appended ?? true; },
    registerSelectionChange: listener => document.addEventListener('selectionchange', listener),
  });
  const ctx = {
    sourcePath: 'notes/a.md',
    getSectionInfo: (el: HTMLElement) => SECTIONS[el.dataset.section ?? ''] ?? null,
  } as unknown as MarkdownPostProcessorContext;
  const sections: Record<string, HTMLElement> = {};
  for (const name of Object.keys(SECTIONS)) {
    const el = view.containerEl.createDiv();
    el.dataset.section = name;
    el.createEl('p', { text: `${name} text` });
    review.postProcessor(el, ctx);
    sections[name] = el;
  }
  const select = (from: HTMLElement, to: HTMLElement) => {
    const range = document.createRange();
    range.setStart(from.firstChild!.firstChild!, 0);
    range.setEnd(to.firstChild!.firstChild!, 4);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  };
  // Mirrors opening the command palette: Obsidian reports the selection, then the browser drops it.
  const selectThenOpenPalette = (from: HTMLElement, to: HTMLElement) => {
    select(from, to);
    fireEvent(document, new Event('selectionchange'));
    document.getSelection()!.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
  };
  const command = (id: string): Command => review.commands.find(c => c.id === id)!;
  return { app, view, review, sections, select, selectThenOpenPalette, command, appended };
}

async function addComment(command: Command, text: string) {
  command.checkCallback!(false);
  const dialog = await within(document.body).findByRole('dialog', { name: 'Review comment' });
  const ui = within(dialog);
  fireEvent.input(ui.getByRole('textbox'), { target: { value: text } });
  (ui.getByRole('textbox') as HTMLTextAreaElement).value = text;
  fireEvent.click(ui.getByRole('button', { name: 'Save' }));
}

afterEach(() => {
  document.body.replaceChildren();
  document.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
});

describe('markdown review', () => {
  it('should not offer the add command without a selection', () => {
    const { command } = setup();

    expect(command('markdown-review-add').checkCallback!(true)).toBe(false);
  });

  it('should queue a comment and send one message with path and the block line range', async () => {
    const { sections, select, command, appended } = setup();
    select(sections.intro, sections.body);
    await addComment(command('markdown-review-add'), 'tighten this');

    command('markdown-review-open').callback!();
    const dialog = await within(document.body).findByRole('dialog', { name: 'Review comments (1)' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add to chat input' }));

    expect(appended).toEqual([expect.stringContaining('1. notes/a.md L1-6')]);
  });

  it('should empty the list after sending', async () => {
    const { sections, select, command } = setup();
    select(sections.intro, sections.intro);
    await addComment(command('markdown-review-add'), 'x');
    command('markdown-review-open').callback!();
    fireEvent.click(await within(document.body).findByRole('button', { name: 'Add to chat input' }));

    command('markdown-review-open').callback!();

    expect(await within(document.body).findByRole('dialog', { name: 'Review comments (0)' })).toBeTruthy();
  });

  it('should keep the comments when no chat input is available', async () => {
    const { sections, select, command } = setup({ appended: false });
    select(sections.intro, sections.intro);
    await addComment(command('markdown-review-add'), 'x');
    command('markdown-review-open').callback!();
    fireEvent.click(await within(document.body).findByRole('button', { name: 'Add to chat input' }));

    expect(within(document.body).getByRole('dialog', { name: 'Review comments (1)' })).toBeTruthy();
  });

  it('should delete a comment from the list before sending', async () => {
    const { sections, select, command } = setup();
    select(sections.intro, sections.intro);
    await addComment(command('markdown-review-add'), 'x');
    command('markdown-review-open').callback!();
    fireEvent.click(await within(document.body).findByRole('button', { name: 'Delete' }));

    expect(within(document.body).getByRole('dialog', { name: 'Review comments (0)' })).toBeTruthy();
  });

  it('should not queue a comment on a note with an Excluded tag', () => {
    const { sections, select, command } = setup({ excludedTags: ['private'], tags: ['#private'] });
    select(sections.intro, sections.intro);

    command('markdown-review-add').checkCallback!(false);

    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('notes/a.md'));
  });

  describe('selection dropped by the command palette', () => {
    it('should offer the add command and comment on the remembered selection', async () => {
      const { sections, selectThenOpenPalette, command, appended } = setup();
      selectThenOpenPalette(sections.intro, sections.body);

      expect(command('markdown-review-add').checkCallback!(true)).toBe(true);
      await addComment(command('markdown-review-add'), 'tighten this');
      command('markdown-review-open').callback!();
      const dialog = await within(document.body).findByRole('dialog', { name: 'Review comments (1)' });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add to chat input' }));

      expect(appended).toEqual([expect.stringContaining('1. notes/a.md L1-6')]);
    });

    it('should not offer the add command when nothing was ever selected', () => {
      const { command } = setup();
      fireEvent(document, new Event('selectionchange'));

      expect(command('markdown-review-add').checkCallback!(true)).toBe(false);
    });

    it('should forget the selection when another note becomes active', () => {
      const { app, sections, selectThenOpenPalette, command } = setup();
      selectThenOpenPalette(sections.intro, sections.intro);
      const other = Object.assign(new MarkdownView(new WorkspaceLeaf()), { getMode: () => 'preview' as const });
      Object.assign(app.workspace, { getActiveViewOfType: () => other });
      fireEvent(document, new Event('selectionchange'));

      expect(command('markdown-review-add').checkCallback!(true)).toBe(false);
    });

    it('should forget the selection when the view leaves reading mode', () => {
      const { view, sections, selectThenOpenPalette, command } = setup();
      selectThenOpenPalette(sections.intro, sections.intro);
      Object.assign(view, { getMode: () => 'source' as const });
      fireEvent(document, new Event('selectionchange'));
      Object.assign(view, { getMode: () => 'preview' as const });

      expect(command('markdown-review-add').checkCallback!(true)).toBe(false);
    });

    it('should forget the selection when its text is removed from the document', () => {
      const { sections, selectThenOpenPalette, command } = setup();
      selectThenOpenPalette(sections.intro, sections.intro);
      sections.intro.remove();

      expect(command('markdown-review-add').checkCallback!(true)).toBe(false);
    });

    it('should forget the selection after a comment was added', async () => {
      const { sections, selectThenOpenPalette, command } = setup();
      selectThenOpenPalette(sections.intro, sections.intro);
      await addComment(command('markdown-review-add'), 'x');

      await vi.waitFor(() => expect(command('markdown-review-add').checkCallback!(true)).toBe(false));
    });

    it('should refuse a remembered selection in a note with an Excluded tag', () => {
      const { sections, selectThenOpenPalette, command } = setup({ excludedTags: ['private'], tags: ['#private'] });
      selectThenOpenPalette(sections.intro, sections.intro);

      command('markdown-review-add').checkCallback!(false);

      expect(Notice).toHaveBeenCalledWith(expect.stringContaining('notes/a.md'));
    });
  });
});
