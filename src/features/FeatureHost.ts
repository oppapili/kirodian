import type { App } from 'obsidian';

import type { SharedAppStorage } from '@/core/bootstrap/storage';
import type { ProviderHost } from '@/core/providers/ProviderHost';
import type { ProviderId, SavedProviderSessionRef } from '@/core/providers/types';
import type {
  ClaudianSettings,
  StoredChatModelSelection,
} from '@/core/types';

/** Application capabilities consumed by user-facing features. */
export interface FeatureHost {
  readonly app: App;
  readonly providerHost: ProviderHost;
  readonly settings: Readonly<ClaudianSettings>;
  readonly storage: SharedAppStorage;

  getCommittedSettings(): Readonly<ClaudianSettings>;

  mutateSettings(
    mutation: (settings: ClaudianSettings) => void | Promise<void>,
  ): Promise<void>;
  getActiveEnvironmentVariables(providerId?: ProviderId): string;
  getAgentSkillResourceGeneration(): number;
  notifyAgentSkillsChanged(): Promise<void>;
  notifyProviderChatOptionsChanged(providerId: ProviderId): void;

  /** Provider-native session ids that saved conversations point at, keyed by session id. */
  getSavedProviderSessions(providerId: ProviderId): Promise<ReadonlyMap<string, SavedProviderSessionRef>>;
  /** Deletes the saved conversation (not the provider-native session); running ones are skipped. */
  deleteSavedConversation(conversationId: string): Promise<void>;

  /** Selected execution context, without exposing a chat view or runtime. */
  getActiveModelSelection(): StoredChatModelSelection | null;
}
