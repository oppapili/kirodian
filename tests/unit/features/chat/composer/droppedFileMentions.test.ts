/** @vitest-environment jsdom */

import { appendDroppedFileMentions, formatDroppedFileMention, getDroppedFilePath } from '@/features/chat/composer/droppedFileMentions';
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

describe('getDroppedFilePath', () => {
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
});
