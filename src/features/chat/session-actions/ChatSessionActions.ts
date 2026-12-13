import { Notice } from 'obsidian';

import type { SessionAction } from '@/core/execution';
import { saveExportFile } from '@/features/chat/session-actions/saveExportFile';
import type { AssembledTabRuntime } from '@/features/chat/tabs/types';
import { t } from '@/i18n/i18n';

/** What the palette commands need from the active tab: what is offered now, and how to run it. */
export interface ChatSessionActions {
  readonly available: readonly SessionAction[];
  compact(): Promise<void>;
  export(): Promise<void>;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Binds the session actions of a tab's provider session; failures surface as notices. */
export function createChatSessionActions(tab: AssembledTabRuntime): ChatSessionActions {
  const coordinator = tab.executionCoordinator;
  return {
    get available() {
      return coordinator.availableSessionActions;
    },
    async compact() {
      new Notice(t('chat.sessionActions.compacting'));
      try {
        const { usage } = await coordinator.compactSession();
        if (usage) tab.state.reportUsage(usage);
        new Notice(t('chat.sessionActions.compacted'));
      } catch (error) {
        new Notice(t('chat.sessionActions.failed', { error: describe(error) }));
      }
    },
    async export() {
      try {
        const artifact = await coordinator.exportSession();
        try {
          const saved = await saveExportFile(artifact.filePath);
          if (saved) new Notice(t('chat.sessionActions.exported'));
        } finally {
          // The save already copied the bytes; kiro-cli's temporary zip is no longer needed.
          await artifact.discard();
        }
      } catch (error) {
        new Notice(t('chat.sessionActions.failed', { error: describe(error) }));
      }
    },
  };
}
