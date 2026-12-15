import { Notice, Setting } from 'obsidian';

import type { ProviderSettingsTabRendererContext } from '../../../core/providers/types';
import { t } from '../../../i18n/i18n';
import { confirm } from '../../../shared/modals/ConfirmModal';
import {
  type KiroNativeSession,
  type KiroNativeSessionService,
} from '../app/KiroNativeSessions';

/** How many sessions of other clients are listed; they are read-only, so the list is capped. */
const OTHER_SESSIONS_LIMIT = 50;
const KIRO_PROVIDER_ID = 'kiro' as const;

export type KiroNativeSessionDeleteResult = 'cancelled' | 'deleted' | 'notOwned' | 'running';

export interface KiroNativeSessionDeleteDeps {
  confirmDelete(session: KiroNativeSession): Promise<boolean>;
  context: Pick<ProviderSettingsTabRendererContext, 'deleteSavedConversation' | 'getSavedProviderSessions'>;
  service: KiroNativeSessionService;
}

/**
 * Deletes one kiro-cli session that Kirodian saved, then the Kirodian conversation that points
 * at it. The saved ids are read again after the confirmation, so the deletion rests on the
 * state at the moment of the call. A session Kirodian did not save is refused (and
 * `deleteOwned` checks it once more). If the native delete fails, nothing is changed.
 */
export async function deleteKiroNativeSession(
  deps: KiroNativeSessionDeleteDeps,
  session: KiroNativeSession,
): Promise<KiroNativeSessionDeleteResult> {
  const check = async () => {
    const saved = await deps.context.getSavedProviderSessions(KIRO_PROVIDER_ID);
    return { ref: saved.get(session.sessionId), ownedIds: new Set(saved.keys()) };
  };
  const first = await check();
  if (!first.ref) return 'notOwned';
  if (first.ref.isRunning) return 'running';
  if (!await deps.confirmDelete(session)) return 'cancelled';

  const { ref, ownedIds } = await check();
  if (!ref) return 'notOwned';
  if (ref.isRunning) return 'running';
  await deps.service.deleteOwned(session.sessionId, ownedIds);
  await deps.context.deleteSavedConversation(ref.conversationId);
  return 'deleted';
}

/** Renders the kiro-cli session list (V3) with delete for Kirodian's own sessions. */
export function renderKiroNativeSessionsSection(
  container: HTMLElement,
  context: ProviderSettingsTabRendererContext,
  service: KiroNativeSessionService,
): void {
  new Setting(container).setName(t('settings.kiro.nativeSessions.name')).setHeading();
  const listEl = container.createDiv();
  const deps: KiroNativeSessionDeleteDeps = {
    confirmDelete: session => confirm(
      context.plugin.app,
      t('settings.kiro.nativeSessions.confirm', { title: displayTitle(session) }),
      t('common.delete'),
    ),
    context,
    service,
  };

  const load = async () => {
    listEl.empty();
    listEl.createDiv({ text: t('settings.kiro.nativeSessions.loading') });
    try {
      const [sessions, saved] = await Promise.all([
        service.list(),
        context.getSavedProviderSessions(KIRO_PROVIDER_ID),
      ]);
      listEl.empty();
      const mine = sessions.filter(session => saved.has(session.sessionId));
      const others = sessions.filter(session => !saved.has(session.sessionId));
      renderMine(listEl, mine, deps, load);
      renderOthers(listEl, others);
    } catch (error) {
      listEl.empty();
      listEl.createDiv({
        cls: 'claudian-setting-validation claudian-setting-validation-error',
        text: t('settings.kiro.nativeSessions.loadFailed', { message: errorMessage(error) }),
      });
    }
  };

  new Setting(container)
    .setName(t('settings.kiro.nativeSessions.load'))
    .setDesc(t('settings.kiro.nativeSessions.desc'))
    .addButton(button => button
      .setButtonText(t('settings.kiro.nativeSessions.load'))
      .onClick(() => { void load(); }));
  // The Setting row above is appended after listEl was created; move the list below it.
  container.appendChild(listEl);
}

function renderMine(
  listEl: HTMLElement,
  sessions: readonly KiroNativeSession[],
  deps: KiroNativeSessionDeleteDeps,
  reload: () => Promise<void>,
): void {
  listEl.createEl('h4', { text: t('settings.kiro.nativeSessions.mineHeading', { count: String(sessions.length) }) });
  for (const session of sessions) {
    const setting = describe(new Setting(listEl), session);
    setting.addButton(button => button
      .setButtonText(t('common.delete'))
      .setDestructive()
      .onClick(async () => {
        button.setDisabled(true);
        try {
          const result = await deleteKiroNativeSession(deps, session);
          if (result === 'deleted') {
            new Notice(t('settings.kiro.nativeSessions.deleted'));
            await reload();
            return;
          }
          if (result === 'running') new Notice(t('settings.kiro.nativeSessions.running'));
          if (result === 'notOwned') new Notice(t('settings.kiro.nativeSessions.notOwned'));
        } catch (error) {
          new Notice(t('settings.kiro.nativeSessions.deleteFailed', { message: errorMessage(error) }));
        }
        button.setDisabled(false);
      }));
  }
}

function renderOthers(listEl: HTMLElement, sessions: readonly KiroNativeSession[]): void {
  const details = listEl.createEl('details');
  details.createEl('summary', {
    text: t('settings.kiro.nativeSessions.othersSummary', { count: String(sessions.length) }),
  });
  for (const session of sessions.slice(0, OTHER_SESSIONS_LIMIT)) describe(new Setting(details), session);
  if (sessions.length > OTHER_SESSIONS_LIMIT) {
    details.createDiv({
      text: t('settings.kiro.nativeSessions.othersMore', { count: String(sessions.length - OTHER_SESSIONS_LIMIT) }),
    });
  }
}

function describe(setting: Setting, session: KiroNativeSession): Setting {
  const date = session.updatedAt ? new Date(session.updatedAt).toLocaleString() : '';
  return setting.setName(displayTitle(session)).setDesc([session.cwd, date].filter(Boolean).join(' · '));
}

function displayTitle(session: KiroNativeSession): string {
  return session.title || session.sessionId;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
