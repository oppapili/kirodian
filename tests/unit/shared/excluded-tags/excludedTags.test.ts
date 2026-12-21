import { vaultFile, vaultFolder } from '@test/helpers/vaultEntries';
import type { TFile, TFolder } from 'obsidian';
import { App } from 'obsidian';

import {
  getExcludedTagState,
  isFileExcludedFromContext,
  isPathExcludedFromContext,
  textHasExcludedTag,
} from '@/shared/excluded-tags/excludedTags';

type Cache = import('obsidian').CachedMetadata | null;

function setup(files: Array<TFile | TFolder>, cache: Cache) {
  const app = new App();
  vi.spyOn(app.vault, 'getAllLoadedFiles').mockReturnValue(files);
  vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue(cache);
  return app;
}

const note = () => vaultFile('notes/Secret.md');
const bodyTag = (tag: string) => ({ tags: [{ tag, position: {} as never }] });

describe('getExcludedTagState', () => {
  it('should exclude a note whose frontmatter tags list holds the tag', () => {
    const file = note();
    const app = setup([file], { frontmatter: { tags: ['work', 'private'] } });

    expect(getExcludedTagState(app, file, ['private'])).toBe('excluded');
  });

  it('should exclude a note whose frontmatter tags is one string', () => {
    const file = note();
    const app = setup([file], { frontmatter: { tags: 'private' } });

    expect(getExcludedTagState(app, file, ['private'])).toBe('excluded');
  });

  it('should exclude a note with the tag in its body', () => {
    const file = note();
    const app = setup([file], bodyTag('#private'));

    expect(getExcludedTagState(app, file, ['private'])).toBe('excluded');
  });

  it('should ignore case and a leading # on both sides', () => {
    const file = note();
    const app = setup([file], bodyTag('#Private'));

    expect(getExcludedTagState(app, file, ['#PRIVATE'])).toBe('excluded');
  });

  it('should not exclude a note without the tag', () => {
    const file = note();
    const app = setup([file], bodyTag('#public'));

    expect(getExcludedTagState(app, file, ['private'])).toBe('not-excluded');
  });

  it('should not match a parent tag against a nested tag (unchanged behavior)', () => {
    const file = note();
    const app = setup([file], bodyTag('#private/diary'));

    expect(getExcludedTagState(app, file, ['private'])).toBe('not-excluded');
  });

  it('should not read the singular frontmatter tag property (unchanged behavior)', () => {
    const file = note();
    const app = setup([file], { frontmatter: { tag: 'private' } });

    expect(getExcludedTagState(app, file, ['private'])).toBe('not-excluded');
  });

  it('should report unknown while the metadata is not loaded', () => {
    const file = note();
    const app = setup([file], null);

    expect(getExcludedTagState(app, file, ['private'])).toBe('unknown');
  });

  it('should not read metadata when no tag is configured', () => {
    const file = note();
    const app = setup([file], null);

    expect(getExcludedTagState(app, file, [])).toBe('not-excluded');
  });
});

describe('isFileExcludedFromContext', () => {
  it('should exclude a note whose metadata is not loaded (fail closed)', () => {
    const file = note();
    const app = setup([file], null);

    expect(isFileExcludedFromContext(app, file, ['private'])).toBe(true);
  });

  it('should not exclude a non-Markdown file', () => {
    const file = vaultFile('assets/photo.png');
    const app = setup([file], null);

    expect(isFileExcludedFromContext(app, file, ['private'])).toBe(false);
  });

  it('should not exclude anything when no tag is configured', () => {
    const file = note();
    const app = setup([file], bodyTag('#private'));

    expect(isFileExcludedFromContext(app, file, [])).toBe(false);
  });
});

describe('isPathExcludedFromContext', () => {
  it('should exclude a tagged note by its path', () => {
    const app = setup([note()], bodyTag('#private'));

    expect(isPathExcludedFromContext(app, 'notes/Secret.md', ['private'])).toBe(true);
  });

  it('should not exclude a folder', () => {
    const app = setup([vaultFolder('notes')], bodyTag('#private'));

    expect(isPathExcludedFromContext(app, 'notes', ['private'])).toBe(false);
  });

  it('should not exclude a path that is not in the Vault', () => {
    const app = setup([], bodyTag('#private'));

    expect(isPathExcludedFromContext(app, 'notes/Missing.md', ['private'])).toBe(false);
  });
});

describe('textHasExcludedTag', () => {
  it('should find an excluded tag in free text, ignoring case', () => {
    expect(textHasExcludedTag('Plan for #Private trip', ['private'])).toBe(true);
  });

  it('should not match inside a longer tag', () => {
    expect(textHasExcludedTag('see #privateer', ['private'])).toBe(false);
  });

  it('should not match text that merely contains the word', () => {
    expect(textHasExcludedTag('a private note', ['private'])).toBe(false);
  });

  it('should match nothing when no tag is configured', () => {
    expect(textHasExcludedTag('#private', [])).toBe(false);
  });
});
