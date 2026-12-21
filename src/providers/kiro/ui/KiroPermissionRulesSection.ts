import { Setting } from 'obsidian';

import { t } from '../../../i18n/i18n';
import type { KiroPermissionRulesResult, KiroPermissionRulesService } from '../app/KiroPermissionRules';
import type { KiroPermissionRule } from '../runtime/KiroPermissionRules';

/** Scopes kiro-cli builds in; their rules cannot be edited by the user. */
const BUILT_IN_SCOPES = new Set(['kiro', 'agent']);
/** Scopes whose `source` is a file the user can edit. `workspace` is documented, not observed. */
const FILE_SCOPES = new Set(['user', 'workspace']);

/**
 * Renders the permission rules the latest V3 session loaded, read-only. There is no delete
 * control: kiro-cli has no method to remove a rule, and Kirodian does not write its files.
 */
export function renderKiroPermissionRulesSection(
  container: HTMLElement,
  service: KiroPermissionRulesService,
): void {
  new Setting(container).setName(t('settings.kiro.permissionRules.title')).setHeading();
  const body = container.createDiv({ cls: 'claudian-kiro-permission-rules' });

  const load = async (): Promise<void> => {
    body.empty();
    body.createDiv({ text: t('settings.kiro.permissionRules.loading') });
    let result: KiroPermissionRulesResult;
    try {
      result = await service.load();
    } catch (error) {
      result = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
    body.empty();
    renderResult(body, result);
  };

  new Setting(container)
    .setName(t('settings.kiro.permissionRules.load'))
    .setDesc(t('settings.kiro.permissionRules.desc'))
    .addButton(button => button
      .setButtonText(t('settings.kiro.permissionRules.load'))
      .onClick(() => { void load(); }));
  // The Setting row above is appended after the body was created; move the body below it.
  container.appendChild(body);
}

function renderResult(body: HTMLElement, result: KiroPermissionRulesResult): void {
  switch (result.kind) {
    case 'noSession':
      body.createDiv({ cls: 'claudian-kiro-loaded-context-empty', text: t('settings.kiro.permissionRules.noSession') });
      return;
    case 'unexpected':
      body.createDiv({ cls: 'claudian-kiro-loaded-context-error', text: t('settings.kiro.permissionRules.unexpected') });
      return;
    case 'failed':
      body.createDiv({
        cls: 'claudian-kiro-loaded-context-error',
        text: t('settings.kiro.permissionRules.failed', { message: result.message }),
      });
      return;
    case 'rules':
      renderRules(body, result.rules);
  }
}

function renderRules(body: HTMLElement, rules: readonly KiroPermissionRule[]): void {
  if (rules.length === 0) {
    body.createDiv({ cls: 'claudian-kiro-loaded-context-empty', text: t('settings.kiro.permissionRules.none') });
    return;
  }
  const byScope = new Map<string, KiroPermissionRule[]>();
  for (const rule of rules) byScope.set(rule.scope, [...byScope.get(rule.scope) ?? [], rule]);
  for (const [scope, scoped] of byScope) {
    const group = body.createEl('details', {
      cls: 'claudian-kiro-loaded-context-group',
      attr: BUILT_IN_SCOPES.has(scope) ? undefined : { open: '' },
    });
    group.createEl('summary', { text: `${scopeLabel(scope)} (${scoped.length})` });
    const note = scopeNote(scope);
    if (note) group.createDiv({ cls: 'claudian-kiro-loaded-context-empty', text: note });
    const list = group.createEl('ul');
    for (const rule of scoped) renderRule(list, rule);
  }
}

function renderRule(list: HTMLElement, rule: KiroPermissionRule): void {
  const row = list.createEl('li');
  row.createSpan({ text: `${effectLabel(rule.effect)}: ${rule.capability} ${rule.match.join(', ')}` });
  if (rule.exclude.length > 0) {
    row.createDiv({ text: t('settings.kiro.permissionRules.exclude', { targets: rule.exclude.join(', ') }) });
  }
  if (FILE_SCOPES.has(rule.scope) && rule.source) {
    row.createDiv({ text: t('settings.kiro.permissionRules.editFile', { source: rule.source }) });
  } else if (!BUILT_IN_SCOPES.has(rule.scope) && rule.scope !== 'administration' && rule.source) {
    row.createDiv({ text: t('settings.kiro.permissionRules.source', { source: rule.source }) });
  }
}

function scopeNote(scope: string): string {
  if (BUILT_IN_SCOPES.has(scope)) return t('settings.kiro.permissionRules.noteBuiltIn');
  if (scope === 'administration') return t('settings.kiro.permissionRules.noteOrganization');
  return '';
}

function scopeLabel(scope: string): string {
  switch (scope) {
    case 'kiro': return t('settings.kiro.permissionRules.scope.kiro');
    case 'user': return t('settings.kiro.permissionRules.scope.user');
    case 'agent': return t('settings.kiro.permissionRules.scope.agent');
    case 'workspace': return t('settings.kiro.permissionRules.scope.workspace');
    case 'administration': return t('settings.kiro.permissionRules.scope.administration');
    default: return scope;
  }
}

function effectLabel(effect: string): string {
  switch (effect) {
    case 'allow': return t('settings.kiro.permissionRules.effect.allow');
    case 'deny': return t('settings.kiro.permissionRules.effect.deny');
    case 'ask': return t('settings.kiro.permissionRules.effect.ask');
    default: return effect;
  }
}
