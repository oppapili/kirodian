/** @vitest-environment jsdom */
import '@/providers';

import { createSessionBrowserHost } from '@test/helpers/features/chat/SessionBrowserTestHarness';
import { testDate } from '@test/helpers/testClock';
import { fireEvent, within } from '@testing-library/dom';
import { App } from 'obsidian';

import type { ConversationMeta } from '@/core/types';
import { SessionManagerSurface } from '@/features/chat/session-manager/SessionManagerSurface';
import { t } from '@/i18n/i18n';

function conversation(id: string, overrides: Partial<ConversationMeta> = {}): ConversationMeta {
  const at = testDate({ hours: -1 }).getTime();
  return {
    id,
    providerId: 'kiro',
    title: id,
    createdAt: at,
    lastActivityAt: at,
    messageCount: 1,
    preview: '',
    ...overrides,
  };
}

async function createCompactSurface(conversations: ConversationMeta[]) {
  const { plugin } = await createSessionBrowserHost({
    conversations,
    host: { app: new App(), settings: { enableAutoTitleGeneration: false } },
  });
  const openConversation = vi.fn().mockResolvedValue(undefined);
  const surface = new SessionManagerSurface({
    plugin,
    navigation: {
      contentExists: () => true,
      getConversationStatus: () => ({ openState: 'closed', isRunning: false }),
      openConversation,
      openSessionConversation: vi.fn().mockResolvedValue(undefined),
      startLinkedContentConversation: vi.fn().mockResolvedValue(undefined),
      startProjectConversation: vi.fn().mockResolvedValue(undefined),
    },
    getActiveTab: () => null,
    isWide: () => false,
    canCreateTab: () => true,
    requestNew: vi.fn(),
    notifyOtherViews: vi.fn(),
  });
  const host = document.body.createDiv();
  onTestFinished(() => surface.dispose());
  surface.mountHistoryControl(host);
  fireEvent.click(within(host).getByRole('button', { name: 'Chat history' }));
  const menu = host.querySelector<HTMLElement>('.claudian-history-menu')!;
  const search = () => within(menu).getByRole('searchbox') as HTMLInputElement;
  const titles = () => Array.from(menu.querySelectorAll('.claudian-history-item-title')).map(el => el.textContent);
  const type = (value: string) => fireEvent.input(search(), { target: { value } });
  return { host, menu, openConversation, search, surface, titles, type };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('history dropdown search', () => {
  const sessions = () => [
    conversation('a', { title: 'Release notes' }),
    conversation('b', { title: '日本語の設計メモ' }),
    conversation('c', { title: 'Bug triage' }),
  ];

  it('should list only the sessions whose title matches the query', async () => {
    const ui = await createCompactSurface(sessions());

    ui.type('bug');

    expect(ui.titles()).toEqual(['Bug triage']);
  });

  it('should match a Japanese query', async () => {
    const ui = await createCompactSurface(sessions());

    ui.type('設計');

    expect(ui.titles()).toEqual(['日本語の設計メモ']);
  });

  it('should list every session for an empty or blank query', async () => {
    const ui = await createCompactSurface(sessions());

    ui.type('   ');

    expect(ui.titles()).toHaveLength(3);
  });

  it('should show the no-match state when nothing matches', async () => {
    const ui = await createCompactSurface(sessions());

    ui.type('zzz');

    expect(ui.titles()).toEqual([]);
  });

  it('should restore the full list when the clear button is pressed', async () => {
    const ui = await createCompactSurface(sessions());
    ui.type('bug');

    fireEvent.click(within(ui.menu).getByRole('button', { name: t('chat.sessions.clearSearch') }));

    expect(ui.titles()).toHaveLength(3);
  });

  it('should start a reopened menu with an empty query', async () => {
    const ui = await createCompactSurface(sessions());
    ui.type('bug');
    fireEvent.click(within(ui.host).getByRole('button', { name: 'Chat history' }));

    fireEvent.click(within(ui.host).getByRole('button', { name: 'Chat history' }));

    expect([ui.search().value, ui.titles().length]).toEqual(['', 3]);
  });

  it('should wait for an IME composition to commit before filtering', async () => {
    const ui = await createCompactSurface(sessions());

    fireEvent.compositionStart(ui.search());
    ui.type('せっ');

    expect(ui.titles()).toHaveLength(3);
  });

  it('should open the first match when Enter is pressed', async () => {
    const ui = await createCompactSurface(sessions());
    ui.type('release');

    fireEvent.keyDown(ui.search(), { key: 'Enter' });

    expect(ui.openConversation).toHaveBeenCalledWith('a', undefined);
  });

  it('should clear the query on the first Escape and close the menu on the second', async () => {
    const ui = await createCompactSurface(sessions());
    ui.type('bug');

    const first = ui.surface.handleEscape();
    const second = ui.surface.handleEscape();

    expect([first, second, ui.menu.hasClass('visible')]).toEqual([true, true, false]);
  });

  it('should keep a very long title searchable', async () => {
    const long = `${'x'.repeat(300)} needle`;
    const ui = await createCompactSurface([...sessions(), conversation('long', { title: long })]);

    ui.type('needle');

    expect(ui.titles()).toEqual([long]);
  });
});

describe('session lineage', () => {
  it('should show the source title under a fork', async () => {
    const ui = await createCompactSurface([
      conversation('src', { title: 'Source talk' }),
      conversation('fork', { title: 'Fork talk', origin: { kind: 'fork', conversationId: 'src' } }),
    ]);

    const lines = Array.from(ui.menu.querySelectorAll('.claudian-history-item-lineage')).map(el => el.textContent);

    expect(lines).toEqual([t('chat.sessions.lineage.fork', { title: 'Source talk' })]);
  });

  it('should show each link of a fork chain', async () => {
    const ui = await createCompactSurface([
      conversation('root', { title: 'Root' }),
      conversation('mid', { title: 'Mid', origin: { kind: 'fork', conversationId: 'root' } }),
      conversation('leaf', { title: 'Leaf', origin: { kind: 'fork', conversationId: 'mid' } }),
    ]);

    const lines = Array.from(ui.menu.querySelectorAll('.claudian-history-item-lineage')).map(el => el.textContent);

    expect(lines.sort()).toEqual([
      t('chat.sessions.lineage.fork', { title: 'Mid' }),
      t('chat.sessions.lineage.fork', { title: 'Root' }),
    ].sort());
  });

  it('should show no lineage when the source session was deleted', async () => {
    const ui = await createCompactSurface([
      conversation('fork', { origin: { kind: 'fork', conversationId: 'gone' } }),
    ]);

    expect(ui.menu.querySelector('.claudian-history-item-lineage')).toBeNull();
  });
});
