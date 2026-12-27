import type { App } from 'obsidian';
import * as path from 'path';

import type { ComposerInputElement } from '@/shared/composer-dropdown/types';
import { isPathExcludedFromContext } from '@/shared/excluded-tags/excludedTags';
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

/** Vault-relative path of a file inside the Vault, or null for a file outside it. */
function toVaultRelativePath(
  filePath: string,
  vaultPath: string | null,
  pathApi: typeof path,
): string | null {
  if (!vaultPath) return null;
  const relative = pathApi.relative(vaultPath, filePath);
  if (relative && !relative.startsWith('..') && !pathApi.isAbsolute(relative)) {
    return relative.split(pathApi.sep).join('/');
  }
  return null;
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
  const relative = toVaultRelativePath(filePath, vaultPath, pathApi);
  if (relative) return formatVaultFileMention(relative);
  // shortcut: outside the Vault a path with spaces is not quoted (mentions have no quoting), upgrade with a quoted mention form.
  return formatVaultFileMention(filePath);
}

/** Whether a dropped file is a Vault note carrying an Excluded tag. Files outside the Vault have no tags. */
export function isDroppedFileExcluded(
  app: App,
  filePath: string,
  vaultPath: string | null,
  excludedTags: readonly string[],
  pathApi: typeof path = path,
): boolean {
  const relative = toVaultRelativePath(filePath, vaultPath, pathApi);
  return relative !== null && isPathExcludedFromContext(app, relative, excludedTags);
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

  // Use InputEvent with inputType 'insertFromDrop' so that listeners can distinguish
  // a programmatic drop insertion from user-typed input, e.g. to suppress the mention
  // completion popup that would otherwise show "No matches" for the inserted path.
  const win = inputEl.ownerDocument.defaultView ?? window;
  const InputEventConstructor = (win as unknown as { InputEvent?: typeof InputEvent }).InputEvent ?? InputEvent;
  inputEl.dispatchEvent(new InputEventConstructor('input', { bubbles: true, inputType: 'insertFromDrop' }));
  inputEl.focus();
}
