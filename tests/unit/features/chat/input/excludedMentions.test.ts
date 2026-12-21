import { vaultFile } from '@test/helpers/vaultEntries';
import { App } from 'obsidian';

import { findExcludedMentions } from '@/features/chat/input/excludedMentions';

function setup(tagsByPath: Record<string, string[]>) {
  const files = Object.keys(tagsByPath).map(path => vaultFile(path));
  const app = new App();
  vi.spyOn(app.vault, 'getAllLoadedFiles').mockReturnValue(files);
  vi.spyOn(app.metadataCache, 'getFileCache').mockImplementation(file => ({
    tags: (tagsByPath[file.path] ?? []).map(tag => ({ tag, position: {} as never })),
  }));
  vi.spyOn(app.metadataCache, 'getFirstLinkpathDest').mockImplementation(
    link => files.find(file => file.path === link || file.path === `${link}.md`) ?? null,
  );
  return app;
}

describe('findExcludedMentions', () => {
  const vault = { 'notes/Secret.md': ['#private'], 'notes/Open.md': ['#public'] };

  it('should find an @path mention of a tagged note', () => {
    expect(findExcludedMentions(setup(vault), 'read @notes/Secret.md please', ['private']))
      .toEqual(['notes/Secret.md']);
  });

  it('should find a wikilink to a tagged note, with an alias', () => {
    expect(findExcludedMentions(setup(vault), 'see [[notes/Secret.md|Secret]]', ['private']))
      .toEqual(['notes/Secret.md']);
  });

  it('should resolve a wikilink without its extension', () => {
    expect(findExcludedMentions(setup(vault), 'see [[notes/Secret]]', ['private']))
      .toEqual(['notes/Secret.md']);
  });

  it('should leave a mention of an untagged note alone', () => {
    expect(findExcludedMentions(setup(vault), '@notes/Open.md and [[notes/Open.md]]', ['private']))
      .toEqual([]);
  });

  it('should report nothing when no tag is configured', () => {
    expect(findExcludedMentions(setup(vault), '@notes/Secret.md [[notes/Secret.md]]', []))
      .toEqual([]);
  });
});
