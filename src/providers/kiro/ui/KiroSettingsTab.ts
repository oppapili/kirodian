import * as fs from 'node:fs';
import * as path from 'node:path';

import { Setting } from 'obsidian';

import { probeCLIInstallation } from '@/core/providers/cli/CLIInstallationProbe';
import { getRuntimeEnvironmentVariables } from '@/core/providers/providerEnvironment';
import { KIRO_PROVIDER_ICON } from '@/shared/icons';
import { renderCLIInstallationSetting } from '@/shared/settings/CLIInstallationSetting';

import { getInstallationKey as getHostnameKey } from '../../../core/device/InstallationKey';
import { normalizeConfiguredCLIPath } from '../../../core/process/cliPath';
import { ProviderSettingsCoordinator } from '../../../core/providers/ProviderSettingsCoordinator';
import { ProviderWorkspaceRegistry } from '../../../core/providers/ProviderWorkspaceRegistry';
import type { ProviderSettingsTabRenderer } from '../../../core/providers/types';
import type { ClaudianSettings } from '../../../core/types';
import { t } from '../../../i18n/i18n';
import { renderEnvironmentSettingsSection } from '../../../shared/settings/EnvironmentSettingsSection';
import type { ProviderEnablementSettingOptions } from '../../../shared/settings/ProviderEnablementSetting';
import {
  renderLastEnabledProviderWarning,
  renderProviderModelEnablementWarning,
} from '../../../shared/settings/ProviderModelEnablementWarning';
import { renderProviderModelsSection } from '../../../shared/settings/ProviderModelsSection';
import type { KiroWorkspaceServices } from '../app/KiroWorkspaceServices';
import {
  clearCurrentKiroCatalog,
  getKiroProviderSettings,
  normalizeKiroACPEngine,
  updateKiroProviderSettings,
} from '../settings';
import { renderKiroLoadedContextSection } from './KiroLoadedContextSection';
import { renderKiroNativeSessionsSection } from './KiroNativeSessionsSection';
import { renderKiroPermissionRulesSection } from './KiroPermissionRulesSection';

const KIRO_PROVIDER_ID = 'kiro' as const;

export const kiroSettingsTabRenderer: ProviderSettingsTabRenderer = {
  render(container, context) {
    const settingsBag = context.plugin.settings as unknown as Record<string, unknown>;
    const hostnameKey = getHostnameKey();
    const workspace = getKiroWorkspaceServices();

    const enablement: Omit<ProviderEnablementSettingOptions, 'container' | 'description'> = {
      getValue: () => getKiroProviderSettings(settingsBag).enabled,
      name: t('settings.providerEnablement.name', { provider: 'Kiro' }),
      onChange: async (enabled) => {
        if (!ProviderSettingsCoordinator.canApplyProviderEnablement(
          settingsBag,
          KIRO_PROVIDER_ID,
          enabled,
        )) {
          lastProviderWarning.showFor();
          return;
        }

        let accepted = true;
        await context.plugin.runProviderExecutionTransition(
          [KIRO_PROVIDER_ID],
          async () => context.plugin.mutateSettings((settings) => {
            accepted = ProviderSettingsCoordinator.applyProviderEnablement(
              settings,
              KIRO_PROVIDER_ID,
              enabled,
            );
          }),
        );
        if (accepted) {
          lastProviderWarning.hide();
        } else {
          lastProviderWarning.showFor();
        }
        modelWarning.context.notifyProviderModelOptionsChanged(KIRO_PROVIDER_ID);
      },
    };

    const installationContainer = container.createDiv();
    const lastProviderWarning = renderLastEnabledProviderWarning(container);

    const modelWarning = renderProviderModelEnablementWarning(container, context, {
      getHasEnabledModels: () => {
        const current = getKiroProviderSettings(settingsBag);
        return (current.visibleModels ?? current.currentCatalog?.models ?? []).length > 0;
      },
      getIsEnabled: () => getKiroProviderSettings(settingsBag).enabled,
      providerId: KIRO_PROVIDER_ID,
      providerName: 'Kiro',
    });

    renderCLIInstallationSetting({
      cliName: t('settings.kiro.cliName'),
      icon: KIRO_PROVIDER_ICON,
      inspect: async () => {
        const settings = context.plugin.settings as unknown as Record<string, unknown>;
        const config = getKiroProviderSettings(settings);
        return probeCLIInstallation({
          path: await context.plugin.getResolvedProviderCliPath('kiro'),
          configuredPath: config.cliPathsByHost[hostnameKey] || config.cliPath,
          args: ['--version'],
          env: { ...process.env, ...getRuntimeEnvironmentVariables(settings, 'kiro') },
        });
      },
      container: installationContainer,
      enablement,
      getValue: () => {
        const current = getKiroProviderSettings(settingsBag);
        return current.cliPathsByHost[hostnameKey] ?? current.cliPath ?? '';
      },
      name: t('settings.cliPath.genericName'),
      onChange: async (value) => {
        const cliPathsByHost = {
          ...getKiroProviderSettings(settingsBag).cliPathsByHost,
        };
        if (value) {
          cliPathsByHost[hostnameKey] = value;
        } else {
          delete cliPathsByHost[hostnameKey];
        }
        const mutation = (settings: ClaudianSettings): void => {
          updateKiroProviderSettings(settings, {
            cliPath: '',
            cliPathsByHost,
          });
          clearCurrentKiroCatalog(settings);
        };
        await context.plugin.applyProviderRuntimeSettings(
          [KIRO_PROVIDER_ID],
          mutation,
          () => workspace.cliResolver.reset(),
        );
        modelWarning.context.notifyProviderModelOptionsChanged(KIRO_PROVIDER_ID);
      },
      placeholder: process.platform === 'win32'
        ? 'C:\\Users\\you\\AppData\\Roaming\\npm\\kiro.cmd'
        : '/usr/local/bin/kiro',
      validate: validateCLIPath,
    });

    new Setting(container)
      .setName(t('settings.kiro.acpEngine.name'))
      .setDesc(t('settings.kiro.acpEngine.desc'))
      .addDropdown(dropdown => dropdown
        .addOption('v2', t('settings.kiro.acpEngine.v2'))
        .addOption('v3', t('settings.kiro.acpEngine.v3'))
        .setValue(getKiroProviderSettings(settingsBag).acpEngine)
        .onChange(async (value) => {
          await context.plugin.applyProviderRuntimeSettings(
            [KIRO_PROVIDER_ID],
            settings => { updateKiroProviderSettings(settings, { acpEngine: normalizeKiroACPEngine(value) }); },
          );
          nativeSessionsEl.toggleClass('claudian-hidden', normalizeKiroACPEngine(value) !== 'v3');
          permissionRulesEl.toggleClass('claudian-hidden', normalizeKiroACPEngine(value) !== 'v3');
        }));

    // V3 only: `session/list` and `session/delete` exist on no other engine. The section follows
    // the engine dropdown above without re-rendering the tab.
    const nativeSessionsEl = container.createDiv();
    renderKiroNativeSessionsSection(nativeSessionsEl, context, workspace.nativeSessions);
    nativeSessionsEl.toggleClass('claudian-hidden', getKiroProviderSettings(settingsBag).acpEngine !== 'v3');

    new Setting(container).setName(t('settings.models')).setHeading();
    const modelPicker = renderProviderModelsSection(
      container,
      KIRO_PROVIDER_ID,
      'Kiro',
      workspace.modelCatalog!,
      () => modelWarning.refresh(),
    );

    // Pre-fetch the agent catalog alongside the models so the toolbar's Agent
    // selector populates (and persists host-scoped) without waiting for the first
    // prompt to establish a session. Best-effort: failures leave the prior snapshot.
    void workspace.refreshAgentCatalog().catch(() => {});

    new Setting(container).setName(t('settings.agentSkills.sectionTitle')).setHeading();
    context.renderAgentSkillSettings(container, KIRO_PROVIDER_ID);

    renderKiroLoadedContextSection(container, workspace.loadedContextStore);

    // V3 only: `_kiro/permissions/list` is answered by no other engine.
    const permissionRulesEl = container.createDiv();
    renderKiroPermissionRulesSection(permissionRulesEl, workspace.permissionRules);
    permissionRulesEl.toggleClass('claudian-hidden', getKiroProviderSettings(settingsBag).acpEngine !== 'v3');

    renderEnvironmentSettingsSection({
      container,
      desc: t('settings.kiro.environment.desc'),
      heading: t('settings.environment'),
      name: t('settings.kiro.environment.name'),
      placeholder: 'KIRO_HOME=/path/to/kiro-home\nKIRO_DEFAULT_MODEL=kiro-code-fast-1',
      plugin: context.plugin,
      renderCustomContextLimits: target => context.renderCustomContextLimits(target, KIRO_PROVIDER_ID),
      scope: 'provider:kiro',
    });
    return modelPicker;
  },
};

function validateCLIPath(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const expandedPath = normalizeConfiguredCLIPath(trimmed);
  if (!path.posix.isAbsolute(expandedPath) && !path.win32.isAbsolute(expandedPath)) {
    return t('settings.cliPath.validation.mustBeAbsolute');
  }
  try {
    if (!fs.existsSync(expandedPath)) {
      return t('settings.cliPath.validation.notExist');
    }
    if (!fs.statSync(expandedPath).isFile()) {
      return t('settings.cliPath.validation.notFile');
    }
    if (process.platform !== 'win32') {
      fs.accessSync(expandedPath, fs.constants.X_OK);
    }
  } catch {
    return process.platform === 'win32'
      ? t('settings.cliPath.validation.notAccessible')
      : t('settings.cliPath.validation.notExecutable');
  }
  return null;
}

function getKiroWorkspaceServices(): KiroWorkspaceServices {
  return ProviderWorkspaceRegistry.requireServices(KIRO_PROVIDER_ID) as KiroWorkspaceServices;
}
