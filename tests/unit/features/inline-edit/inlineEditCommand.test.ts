import { vaultFile } from '@test/helpers/vaultEntries';
import { App, type Editor, MarkdownView, Notice, WorkspaceLeaf } from 'obsidian';

import type { FeatureHost } from '@/features/FeatureHost';
import { createInlineEditCommand } from '@/features/inline-edit/inlineEditCommand';
import type { InlineEditSessionOwner } from '@/features/inline-edit/InlineEditSessionOwner';
import { InlineEditModal } from '@/features/inline-edit/ui/InlineEditModal';

vi.mock('@/features/inline-edit/ui/InlineEditModal', () => ({
  InlineEditModal: vi.fn().mockImplementation(function () {
    return { openAndWait: vi.fn().mockResolvedValue({ decision: 'reject' }) };
  }),
}));

function run(cache: import('obsidian').CachedMetadata | null, excludedTags: string[]) {
  const file = vaultFile('notes/Secret.md');
  const app = new App();
  vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue(cache);
  const host = { app, settings: { excludedTags } } as unknown as FeatureHost;
  const command = createInlineEditCommand({
    host, component: {} as never, sessions: {} as InlineEditSessionOwner,
  });
  const view = Object.assign(new MarkdownView(new WorkspaceLeaf()), { file });
  const editor = {
    getSelection: () => 'text', getCursor: () => ({ line: 0, ch: 0 }), getLine: () => '', lineCount: () => 1,
  } as unknown as Editor;
  return command.editorCallback!(editor, view);
}

beforeEach(() => vi.clearAllMocks());

describe('inline edit command and Excluded tags', () => {
  it('should not open for a note with an Excluded tag', async () => {
    await run({ tags: [{ tag: '#private', position: {} as never }] }, ['private']);

    expect(InlineEditModal).not.toHaveBeenCalled();
  });

  it('should tell the user why it did not open', async () => {
    await run({ tags: [{ tag: '#private', position: {} as never }] }, ['private']);

    expect(Notice).toHaveBeenCalledWith(expect.stringContaining('notes/Secret.md'));
  });

  it('should open for a note without the tag', async () => {
    await run({ tags: [] }, ['private']);

    expect(InlineEditModal).toHaveBeenCalledTimes(1);
  });

  it('should open when no Excluded tag is configured', async () => {
    await run({ tags: [{ tag: '#private', position: {} as never }] }, []);

    expect(InlineEditModal).toHaveBeenCalledTimes(1);
  });
});
