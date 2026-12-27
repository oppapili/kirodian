import { Setting } from 'obsidian';

import { t } from '../../../i18n/i18n';
import type {
  KiroLoadedContext,
  KiroLoadedContextStore,
  KiroLoadedItem,
  KiroLoadedMcpServer,
} from '../runtime/KiroLoadedContext';

/**
 * Renders what the latest V3 session loaded (MCP servers with their connection
 * state, steering documents, skills) under the settings heading, and re-renders
 * while the tab stays open. V2 sends no such notifications, so it shows the hint.
 */
export function renderKiroLoadedContextSection(
  container: HTMLElement,
  store: KiroLoadedContextStore,
): void {
  new Setting(container).setName(t('settings.kiro.loadedContext.title')).setHeading();
  const body = container.createDiv({ cls: 'claudian-kiro-loaded-context' });
  const render = (): void => renderBody(body, store.latest());
  render();
  // The settings tab has no dispose hook: drop the listener once its DOM is gone.
  const unsubscribe = store.subscribe(() => {
    if (!body.isConnected) {
      unsubscribe();
      return;
    }
    render();
  });
}

function renderBody(body: HTMLElement, context: KiroLoadedContext | null): void {
  body.empty();
  body.createDiv({
    cls: 'setting-item-description',
    text: t('settings.kiro.loadedContext.desc'),
  });
  if (!context) {
    body.createDiv({
      cls: 'claudian-kiro-loaded-context-empty',
      text: t('settings.kiro.loadedContext.empty'),
    });
    return;
  }
  const failed = context.mcpServers.filter(server => server.status === 'failed');
  if (failed.length > 0) {
    body.createDiv({
      cls: 'claudian-kiro-loaded-context-warning',
      attr: { role: 'alert' },
      text: t('settings.kiro.loadedContext.mcpFailedNotice', {
        servers: failed.map(server => server.name).join(', '),
      }),
    });
  }
  renderGroup(body, t('settings.kiro.loadedContext.mcp'), context.mcpServers.length, list => {
    for (const server of context.mcpServers) renderServer(list, server);
  });
  renderGroup(body, t('settings.kiro.loadedContext.steering'), context.steering.length, list => {
    for (const item of context.steering) renderItem(list, item);
  });
  renderGroup(body, t('settings.kiro.loadedContext.skills'), context.skills.length, list => {
    for (const item of context.skills) renderItem(list, item);
  });
}

function renderGroup(
  body: HTMLElement,
  title: string,
  count: number,
  fill: (list: HTMLElement) => void,
): void {
  const group = body.createEl('details', { cls: 'claudian-kiro-loaded-context-group' });
  group.createEl('summary', { text: `${title} (${count})` });
  if (count === 0) {
    group.createDiv({ cls: 'claudian-kiro-loaded-context-empty', text: t('settings.kiro.loadedContext.none') });
    return;
  }
  fill(group.createEl('ul'));
}

function renderItem(list: HTMLElement, item: KiroLoadedItem): void {
  list.createEl('li', { text: item.scope ? `${item.name} (${item.scope})` : item.name });
}

function renderServer(list: HTMLElement, server: KiroLoadedMcpServer): void {
  const failed = server.status === 'failed';
  const row = list.createEl('li', {
    cls: failed ? 'claudian-kiro-loaded-context-failed' : undefined,
  });
  row.createSpan({ text: `${server.name}: ${statusLabel(server.status)}` });
  if (server.toolNames.length > 0) {
    const tools = row.createEl('details', { cls: 'claudian-kiro-loaded-context-tools' });
    tools.createEl('summary', {
      text: t('settings.kiro.loadedContext.toolCount', { count: String(server.toolNames.length) }),
    });
    tools.createDiv({ text: server.toolNames.join(', ') });
  }
  if (failed && server.errorMessage) {
    row.createDiv({ cls: 'claudian-kiro-loaded-context-error', text: server.errorMessage });
  }
}

function statusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case 'connecting': return t('settings.kiro.loadedContext.status.connecting');
    case 'connected': return t('settings.kiro.loadedContext.status.connected');
    case 'failed': return t('settings.kiro.loadedContext.status.failed');
    case 'uninitialized': return t('settings.kiro.loadedContext.status.uninitialized');
    default: return status;
  }
}
