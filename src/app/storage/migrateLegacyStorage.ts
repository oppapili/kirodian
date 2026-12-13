import {
  CLAUDIAN_SETTINGS_PATH,
  LEGACY_CLAUDIAN_STORAGE_PATH,
  PLUGIN_STORAGE_PATH,
  PROJECTS_PATH,
  SESSIONS_PATH,
} from '@/core/bootstrap/storagePaths';
import type { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

const LEGACY_SETTINGS_PATH = `${LEGACY_CLAUDIAN_STORAGE_PATH}/claudian-settings.json`;
const LEGACY_SESSIONS_FOLDER = `${LEGACY_CLAUDIAN_STORAGE_PATH}/sessions/`;
const LEGACY_PROJECTS_FOLDER = `${LEGACY_CLAUDIAN_STORAGE_PATH}/projects/`;
const MARKER_FILE_NAME = '.migrated-from-claudian';

export type LegacyMigrationAdapter = Pick<
  VaultFileAdapter,
  'ensureFolder' | 'exists' | 'listFilesRecursive' | 'read' | 'write'
>;

export interface LegacyMigrationResult {
  readonly copied: number;
  /** Files whose target already existed; the target always wins. */
  readonly skipped: number;
}

/**
 * Where a legacy file goes, and the content to write there. A project record also has its memory path
 * re-pointed at the copied memory file; the legacy record itself is never edited.
 */
function planCopy(file: string, content: string): { target: string; content: string } | null {
  if (file === LEGACY_SETTINGS_PATH) return { target: CLAUDIAN_SETTINGS_PATH, content };
  if (file.startsWith(LEGACY_SESSIONS_FOLDER)) {
    return { target: `${SESSIONS_PATH}/${file.slice(LEGACY_SESSIONS_FOLDER.length)}`, content };
  }
  if (file.startsWith(LEGACY_PROJECTS_FOLDER)) {
    const relative = file.slice(LEGACY_PROJECTS_FOLDER.length);
    return { target: `${PROJECTS_PATH}/${relative}`, content: !relative.includes('/') && relative.endsWith('.json') ? repointMemoryPath(content) : content };
  }
  return null;
}

function repointMemoryPath(content: string): string {
  try {
    const record = JSON.parse(content) as Record<string, unknown>;
    if (typeof record.memoryPath !== 'string' || !record.memoryPath.startsWith(LEGACY_PROJECTS_FOLDER)) return content;
    const next = { ...record, memoryPath: `${PROJECTS_PATH}/${record.memoryPath.slice(LEGACY_PROJECTS_FOLDER.length)}` };
    return `${JSON.stringify(next, null, 2)}\n`;
  } catch {
    // An unreadable record is copied as is; the project loader skips it the same way it did before.
    return content;
  }
}

/**
 * Copies the settings, session history and project files of the legacy vault-root `.claudian` folder into the
 * plugin data folder. Data safety rules:
 * - Sources are only read: `.claudian` is never edited or deleted.
 * - A target that already exists is never overwritten.
 * - Each copy is read back and compared, and an error stops the run before the marker is written, so the next
 *   launch retries and only fills what is missing.
 * - The marker records a finished run, so a session deleted afterwards is not copied back.
 * Throws on the first failure; callers must not load storage after a failed migration.
 */
export async function migrateLegacyStorage(adapter: LegacyMigrationAdapter): Promise<LegacyMigrationResult> {
  const marker = `${PLUGIN_STORAGE_PATH}/${MARKER_FILE_NAME}`;
  if (await adapter.exists(marker) || !await adapter.exists(LEGACY_CLAUDIAN_STORAGE_PATH)) {
    return { copied: 0, skipped: 0 };
  }
  let copied = 0;
  let skipped = 0;
  const files = (await adapter.listFilesRecursive(LEGACY_CLAUDIAN_STORAGE_PATH)).sort();
  for (const file of files) {
    if (file.endsWith('.tmp')) continue;
    const source = planCopy(file, await adapter.read(file));
    if (!source) continue;
    if (await adapter.exists(source.target)) {
      skipped += 1;
      continue;
    }
    await adapter.write(source.target, source.content);
    if (await adapter.read(source.target) !== source.content) {
      throw new Error(`Legacy storage migration could not verify ${source.target}; ${file} is unchanged`);
    }
    copied += 1;
  }
  await adapter.ensureFolder(PLUGIN_STORAGE_PATH);
  await adapter.write(marker, `${new Date().toISOString()}\n`);
  return { copied, skipped };
}
