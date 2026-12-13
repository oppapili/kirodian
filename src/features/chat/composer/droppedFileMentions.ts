import * as path from 'path';

import type { ComposerInputElement } from '@/shared/composer-dropdown/types';
import { formatVaultFileMention } from '@/shared/mention/formatMention';

/** Absolute path of a file dropped from the OS, or null when the platform exposes none. */
export function getDroppedFilePath(file: File): string | null {
  const filePath = (file as File & { path?: unknown }).path;
  return typeof filePath === 'string' && filePath ? filePath : null;
}

/**
 * Formats dropped files as the composer's existing `@path` mention: Vault-relative inside the Vault
 * (the form mention resolution matches), absolute outside it.
 */
export function formatDroppedFileMention(filePath: string, vaultPath: string | null): string {
  if (vaultPath) {
    const relative = path.relative(vaultPath, filePath);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      return formatVaultFileMention(relative.split(path.sep).join('/'));
    }
  }
  // shortcut: outside the Vault a path with spaces is not quoted (mentions have no quoting), upgrade with a quoted mention form.
  return formatVaultFileMention(filePath);
}

/** Appends the mentions at the end of the composer without sending, leaving the caret after them. */
export function appendDroppedFileMentions(
  inputEl: ComposerInputElement,
  filePaths: readonly string[],
  vaultPath: string | null,
): void {
  if (filePaths.length === 0) return;
  const currentValue = inputEl.value;
  const separator = currentValue && !/\s$/.test(currentValue) ? ' ' : '';
  const insertion = separator + filePaths.map(filePath => formatDroppedFileMention(filePath, vaultPath)).join('');
  if (inputEl.replaceText) inputEl.replaceText(currentValue.length, currentValue.length, insertion);
  else inputEl.value = `${currentValue}${insertion}`;

  const cursorPosition = inputEl.value.length;
  inputEl.selectionStart = cursorPosition;
  inputEl.selectionEnd = cursorPosition;

  const EventConstructor = inputEl.ownerDocument.defaultView?.Event ?? Event;
  inputEl.dispatchEvent(new EventConstructor('input', { bubbles: true }));
  inputEl.focus();
}
