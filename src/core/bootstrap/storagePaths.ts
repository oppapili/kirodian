import { type InstallationKey, isInstallationKey } from '@/core/device/InstallationKey';

/** Vault-relative folder of the pre-Kirodian storage; read only to migrate its contents. */
export const LEGACY_CLAUDIAN_STORAGE_PATH = '.claudian';
export const LEGACY_SESSIONS_PATH = '.claude/sessions';

export const DEFAULT_PLUGIN_STORAGE_PATH = '.obsidian/plugins/kirodian';
export const SETTINGS_FILE_NAME = 'kirodian-settings.json';

// Derived paths are live bindings: `configureStoragePaths` re-points them once at startup,
// because the plugin folder depends on the vault's config folder, which is only known at runtime.
/** Vault-relative plugin data folder. Settings sit directly in it; growing data goes under `sessions/`. */
export let PLUGIN_STORAGE_PATH = DEFAULT_PLUGIN_STORAGE_PATH;
export let CLAUDIAN_SETTINGS_PATH = `${PLUGIN_STORAGE_PATH}/${SETTINGS_FILE_NAME}`;
/** Session history. One folder, so a single gitignore line excludes it. */
export let SESSIONS_PATH = `${PLUGIN_STORAGE_PATH}/sessions`;
export let DEVICE_SESSIONS_PATH = `${SESSIONS_PATH}/devices`;
/** Folder of project record files (`<id>.json`). */
export let PROJECTS_PATH = `${PLUGIN_STORAGE_PATH}/projects`;

/**
 * Points every storage path at the plugin data folder (`manifest.dir`, or the config folder plus the plugin id).
 * Call before the first storage read or write.
 */
export function configureStoragePaths(pluginDir: string): void {
  const dir = pluginDir.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!dir || dir.startsWith('/') || /^[A-Za-z]:/.test(dir) || dir.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error(`Plugin data folder must be a normalized vault-relative path: ${JSON.stringify(pluginDir)}`);
  }
  PLUGIN_STORAGE_PATH = dir;
  CLAUDIAN_SETTINGS_PATH = `${dir}/${SETTINGS_FILE_NAME}`;
  SESSIONS_PATH = `${dir}/sessions`;
  DEVICE_SESSIONS_PATH = `${SESSIONS_PATH}/devices`;
  PROJECTS_PATH = `${dir}/projects`;
}

const SAFE_METADATA_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Session ids name metadata files, so they must stay a single safe path segment. */
export function isValidSessionMetadataId(id: string): boolean {
  return SAFE_METADATA_ID_PATTERN.test(id)
    && id !== '.'
    && id !== '..'
    && !/%(?:2f|5c)/i.test(id);
}

export function assertValidSessionMetadataId(id: string): void {
  if (!isValidSessionMetadataId(id)) {
    throw new Error(`Invalid session metadata id: ${JSON.stringify(id)}`);
  }
}

export function isDeviceSettingsKey(value: unknown): value is InstallationKey {
  return isInstallationKey(value);
}

export function getDeviceSessionsPath(deviceKey: string): string {
  if (!isDeviceSettingsKey(deviceKey)) {
    throw new Error('A filesystem-safe device settings key is required for session metadata storage');
  }
  return `${DEVICE_SESSIONS_PATH}/${deviceKey}`;
}
