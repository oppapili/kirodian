import type { App } from 'obsidian';
import { TFile } from 'obsidian';

import { collectBacklinkContext } from '@/core/prompt/BacklinkContext';
import type { ContextInspectorEntry, ContextInspectorSource } from '@/features/chat/composer/ContextInspector';
import type { LinkedContentController } from '@/features/chat/linked-content';
import { isPathExcludedFromContext } from '@/shared/excluded-tags/excludedTags';
import { resolveContextFiles } from '@/shared/mention/contextMentionResolver';

interface LinkedContentSourceDeps {
  app: Pick<App, 'vault' | 'metadataCache'>;
  controller: Pick<LinkedContentController, 'getSnapshot' | 'selectExplicit'>;
  getBacklinkSettings: () => { enabled: boolean; limit: number };
  getExcludedTags: () => readonly string[];
}

/** Only a draft sends Linked content; the first message freezes it and later turns do not resend it. */
function pendingLinkedPath(controller: LinkedContentSourceDeps['controller']): string | null {
  const { mode, path } = controller.getSnapshot();
  return mode === 'auto-draft' || mode === 'explicit-draft' ? path : null;
}

/** The Linked content Note and its Backlink context, as the next first message would carry them. */
export function createLinkedContentInspectorSource(deps: LinkedContentSourceDeps): ContextInspectorSource {
  return {
    id: 'linked-content',
    collect() {
      const path = pendingLinkedPath(deps.controller);
      if (!path) return [];
      const file = deps.app.vault.getAbstractFileByPath(path);
      const entries: ContextInspectorEntry[] = [{
        id: 'linked-content',
        kind: 'note',
        path,
        ...(file instanceof TFile ? { size: { unit: 'bytes' as const, value: file.stat.size } } : {}),
        onRemove: () => deps.controller.selectExplicit(null),
      }];
      const backlinks = deps.getBacklinkSettings();
      const context = backlinks.enabled
        ? collectBacklinkContext(
          deps.app.metadataCache.resolvedLinks,
          path,
          backlinks.limit,
          linked => isPathExcludedFromContext(deps.app, linked, deps.getExcludedTags()),
        )
        : null;
      if (context) {
        entries.push({
          id: 'backlink-context',
          kind: 'backlinks',
          path,
          size: { unit: 'links', value: context.backlinkCount + context.outgoingCount },
        });
      }
      return entries;
    },
  };
}

interface MentionSourceDeps {
  app: Pick<App, 'vault' | 'metadataCache'>;
  getText: () => string;
  getExcludedTags: () => readonly string[];
}

/** Notes named by `@path` in the draft. The message carries the path; the agent reads the file itself. */
export function createMentionInspectorSource(deps: MentionSourceDeps): ContextInspectorSource {
  return {
    id: 'mentions',
    collect() {
      const excludedTags = deps.getExcludedTags();
      return resolveContextFiles(deps.getText(), deps.app.vault.getFiles())
        .filter(path => !isPathExcludedFromContext(deps.app, path, excludedTags))
        .map(path => {
          const file = deps.app.vault.getAbstractFileByPath(path);
          return {
            id: `mention:${path}`,
            kind: 'mention' as const,
            path,
            ...(file instanceof TFile ? { size: { unit: 'bytes' as const, value: file.stat.size } } : {}),
          };
        });
    },
  };
}
