import type { App } from 'obsidian';

import { findComposerWikilinks } from '@/features/chat/composer/composerWikilinks';
import {
  isPathExcludedFromContext,
} from '@/shared/excluded-tags/excludedTags';
import { resolveContextFiles } from '@/shared/mention/contextMentionResolver';

/**
 * Vault notes with an Excluded tag that a message names, by `@path` or `[[wikilink]]`.
 * Typed text bypasses the mention list, so the check runs on the message at submission.
 */
export function findExcludedMentions(
  app: Pick<App, 'vault' | 'metadataCache'>,
  text: string,
  excludedTags: readonly string[],
): string[] {
  if (excludedTags.length === 0) return [];
  const paths = new Set(text.includes('@') ? resolveContextFiles(text, app.vault.getFiles()) : []);
  for (const link of findComposerWikilinks(text)) {
    const target = app.metadataCache.getFirstLinkpathDest(link.linkPath, '')?.path ?? link.linkPath;
    paths.add(target);
    if (!/\.md$/i.test(target)) paths.add(`${target}.md`);
  }
  return [...paths].filter(path => isPathExcludedFromContext(app, path, excludedTags));
}
