import * as path from 'path';

import type { ComposerInputElement } from '@/shared/composer-dropdown/types';
import { formatVaultFileMention } from '@/shared/mention/formatMention';

interface FilePathResolver {
  getPathForFile?: (file: File) => string;
}

function getWebUtils(): FilePathResolver | null {
  try {
    // Obsidian's renderer exposes Node's require; Electron 32+ moved File.path to webUtils.getPathForFile.
    const electron = (window as unknown as { require?: (id: string) => { webUtils?: FilePathResolver } })
      .require?.('electron');
    return electron?.webUtils ?? null;
  } catch {
    return null;
  }
}

/**
 * Absolute path of a file dropped from the OS, or null when the platform exposes none.
 * Prefers `webUtils.getPathForFile` (Electron 32+ removed `File.path`), then falls back to `File.path`.
 */
export function getDroppedFilePath(file: File): string | null {
  const webUtils = getWebUtils();
  if (webUtils?.getPathForFile) {
    try {
      const resolved = webUtils.getPathForFile(file);
      if (typeof resolved === 'string' && resolved) return resolved;
    } catch {
      // Fall through to the legacy property.
    }
  }
  const filePath = (file as File & { path?: unknown }).path;
  return typeof filePath === 'string' && filePath ? filePath : null;
}

/**
 * Formats dropped files as the composer's existing `@path` mention: Vault-relative inside the Vault
 * (the form mention resolution matches), absolute outside it.
 */
export function formatDroppedFileMention(
  filePath: string,
  vaultPath: string | null,
  pathApi: typeof path = path,
): string {
  if (vaultPath) {
    const relative = pathApi.relative(vaultPath, filePath);
    if (relative && !relative.startsWith('..') && !pathApi.isAbsolute(relative)) {
      return formatVaultFileMention(relative.split(pathApi.sep).join('/'));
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
