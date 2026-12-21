import type { App, TFile } from 'obsidian';
import { TFile as TFileClass } from 'obsidian';

import { t } from '@/i18n/i18n';

export type ExcludedTagState = 'excluded' | 'not-excluded' | 'unknown';

type MetadataApp = Pick<App, 'metadataCache'>;
type VaultMetadataApp = Pick<App, 'metadataCache' | 'vault'>;

/** Tags compare without a leading `#` and without case. */
function normalizeTag(tag: string): string {
  return tag.replace(/^#/, '').toLowerCase();
}

function toExcludedSet(excludedTags: readonly string[]): Set<string> {
  return new Set(excludedTags.map(normalizeTag));
}

/**
 * Judges one note against the Excluded tags setting from its frontmatter `tags` and its body `#tag`.
 * With no configured tags nothing is excluded; a note whose metadata is not loaded yet is `unknown`.
 * Nested tags (`#a/b`) match only the full tag, and the singular frontmatter `tag` is not read.
 */
export function getExcludedTagState(
  app: MetadataApp,
  file: TFile,
  excludedTags: readonly string[],
): ExcludedTagState {
  if (excludedTags.length === 0) return 'not-excluded';
  const cache = app.metadataCache.getFileCache(file);
  if (!cache) return 'unknown';
  const fileTags: string[] = [];
  const frontmatterTags: unknown = cache.frontmatter?.tags;
  if (Array.isArray(frontmatterTags)) {
    fileTags.push(...frontmatterTags.filter(
      (tag): tag is string => typeof tag === 'string',
    ));
  } else if (typeof frontmatterTags === 'string') {
    fileTags.push(frontmatterTags);
  }
  if (cache.tags) fileTags.push(...cache.tags.map(tag => tag.tag));
  const excluded = toExcludedSet(excludedTags);
  return fileTags.some(tag => excluded.has(normalizeTag(tag)))
    ? 'excluded'
    : 'not-excluded';
}

/**
 * Whether Kirodian must not send this file as context. Unknown metadata counts as excluded
 * (fail closed). Only Markdown notes carry tags, so other files are never excluded.
 */
export function isFileExcludedFromContext(
  app: MetadataApp,
  file: TFile,
  excludedTags: readonly string[],
): boolean {
  if (excludedTags.length === 0 || file.extension.toLocaleLowerCase() !== 'md') return false;
  return getExcludedTagState(app, file, excludedTags) !== 'not-excluded';
}

/** Same judgment for a Vault path. A path that is not a file (a folder, a missing path) is not excluded. */
export function isPathExcludedFromContext(
  app: VaultMetadataApp,
  path: string,
  excludedTags: readonly string[],
): boolean {
  if (excludedTags.length === 0) return false;
  const file = app.vault.getAbstractFileByPath(path);
  return file instanceof TFileClass && isFileExcludedFromContext(app, file, excludedTags);
}

/** Whether free text (a Canvas text node) contains `#tag` for any excluded tag. */
export function textHasExcludedTag(text: string, excludedTags: readonly string[]): boolean {
  if (excludedTags.length === 0) return false;
  const excluded = toExcludedSet(excludedTags);
  for (const match of text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
    if (excluded.has(normalizeTag(match[1]))) return true;
  }
  return false;
}

/** The one notice shown when something the user chose is kept out of the context. */
export function excludedFromContextMessage(paths: readonly string[]): string {
  return t('chat.excludedTags.notAdded', { paths: paths.join(', ') });
}
