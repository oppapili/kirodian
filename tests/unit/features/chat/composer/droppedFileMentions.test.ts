/** @vitest-environment jsdom */

import { vaultFile } from '@test/helpers/vaultEntries';
import { App } from 'obsidian';
import * as path from 'path';

import { appendDroppedFileMentions, formatDroppedFileMention, getDroppedFilePath, isDroppedFileExcluded } from '@/features/chat/composer/droppedFileMentions';
import type { ComposerInputElement } from '@/shared/composer-dropdown/types';

describe('formatDroppedFileMention', () => {
  it('should use a Vault-relative mention inside the Vault, keeping spaces and Japanese', () => {
    expect(formatDroppedFileMention('/v/dir/日本 語.pdf', '/v')).toBe('@dir/日本 語.pdf ');
  });

  it('should use the absolute path outside the Vault', () => {
    expect(formatDroppedFileMention('/other/a.txt', '/v')).toBe('@/other/a.txt ');
  });

  it('should not treat a sibling folder with the Vault name as inside it', () => {
    expect(formatDroppedFileMention('/v2/a.txt', '/v')).toBe('@/v2/a.txt ');
  });

  it('should use the absolute path when the Vault path is unknown', () => {
    expect(formatDroppedFileMention('/x/a.txt', null)).toBe('@/x/a.txt ');
  });
});

describe('formatDroppedFileMention on Windows paths', () => {
  const vault = 'C:\\Users\\me\\Vault';

  it('should use a Vault-relative mention with forward slashes inside the Vault', () => {
    expect(formatDroppedFileMention('C:\\Users\\me\\Vault\\dir\\a b😀.pdf', vault, path.win32)).toBe('@dir/a b😀.pdf ');
  });

  it('should use the absolute path outside the Vault', () => {
    expect(formatDroppedFileMention('C:\\Users\\me\\Downloads\\a b😀.pdf', vault, path.win32))
      .toBe('@C:\\Users\\me\\Downloads\\a b😀.pdf ');
  });
});

describe('getDroppedFilePath', () => {
  afterEach(() => {
    delete (window as unknown as { require?: unknown }).require;
  });

  it('should prefer webUtils.getPathForFile when File.path is empty (Electron 32+)', () => {
    const getPathForFile = vi.fn().mockReturnValue('C:\\Users\\me\\Downloads\\a b😀.pdf');
    (window as unknown as { require: unknown }).require = () => ({ webUtils: { getPathForFile } });
    expect(getDroppedFilePath(new File([''], 'a.pdf'))).toBe('C:\\Users\\me\\Downloads\\a b😀.pdf');
  });

  it('should fall back to File.path when webUtils is unavailable', () => {
    const file = Object.assign(new File([''], 'a.pdf'), { path: '/x/a.pdf' });
    expect(getDroppedFilePath(file)).toBe('/x/a.pdf');
  });

  it('should fall back to File.path when webUtils returns an empty path', () => {
    (window as unknown as { require: unknown }).require = () => ({ webUtils: { getPathForFile: () => '' } });
    const file = Object.assign(new File([''], 'a.pdf'), { path: '/x/a.pdf' });
    expect(getDroppedFilePath(file)).toBe('/x/a.pdf');
  });

  it('should return null when the file has no path', () => {
    expect(getDroppedFilePath(new File([''], 'a.txt'))).toBeNull();
  });
});

describe('appendDroppedFileMentions', () => {
  function textarea(value: string) {
    const el = document.createElement('textarea') as unknown as ComposerInputElement;
    el.value = value;
    return el;
  }

  it('should append every mention after existing text with one separating space', () => {
    const el = textarea('see');
    appendDroppedFileMentions(el, ['/v/a.txt', '/o/b.txt'], '/v');
    expect(el.value).toBe('see @a.txt @/o/b.txt ');
  });

  it('should dispatch an InputEvent with inputType insertFromDrop', () => {
    const el = textarea('');
    const events: Event[] = [];
    el.addEventListener('input', (e) => events.push(e));
    appendDroppedFileMentions(el, ['/v/a.txt'], '/v');
    expect(events).toHaveLength(1);
    expect(events[0]).toBeInstanceOf(InputEvent);
    expect((events[0] as InputEvent).inputType).toBe('insertFromDrop');
  });
});

describe('isDroppedFileExcluded', () => {
  function setup(cache: import('obsidian').CachedMetadata | null) {
    const app = new App();
    vi.spyOn(app.vault, 'getAllLoadedFiles').mockReturnValue([vaultFile('dir/Secret.md')]);
    vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue(cache);
    return app;
  }
  const tagged = { tags: [{ tag: '#private', position: {} as never }] };

  it('should exclude a dropped Vault note with an excluded tag', () => {
    expect(isDroppedFileExcluded(setup(tagged), '/v/dir/Secret.md', '/v', ['private'])).toBe(true);
  });

  it('should not exclude a dropped Vault note without the tag', () => {
    expect(isDroppedFileExcluded(setup({ tags: [] }), '/v/dir/Secret.md', '/v', ['private'])).toBe(false);
  });

  it('should not exclude a file outside the Vault, which has no tags', () => {
    expect(isDroppedFileExcluded(setup(tagged), '/other/Secret.md', '/v', ['private'])).toBe(false);
  });

  it('should not exclude a dropped note when no tag is configured', () => {
    expect(isDroppedFileExcluded(setup(tagged), '/v/dir/Secret.md', '/v', [])).toBe(false);
  });
});
