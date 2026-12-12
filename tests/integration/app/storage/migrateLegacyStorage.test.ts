import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { App } from 'obsidian';

import { migrateLegacyStorage } from '@/app/storage/migrateLegacyStorage';
import {
  CLAUDIAN_SETTINGS_PATH,
  configureStoragePaths,
  PLUGIN_STORAGE_PATH,
  PROJECTS_PATH,
  SESSIONS_PATH,
} from '@/core/bootstrap/storagePaths';
import { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

const STANDARD_PLUGIN_FOLDER = '.obsidian/plugins/kirodian';
const DEVICE_SESSION = '.claudian/sessions/devices/device-a/s1.meta.json';
const LEGACY_PROJECT = '.claudian/projects/p1.json';
const LEGACY_MEMORY = '.claudian/projects/p1-slug/MEMORY.md';
const MARKER = `${STANDARD_PLUGIN_FOLDER}/.migrated-from-claudian`;

let root: string;
let adapter: VaultFileAdapter;

const abs = (file: string): string => path.join(root, file);
const put = async (file: string, content: string): Promise<void> => {
  await fs.mkdir(path.dirname(abs(file)), { recursive: true });
  await fs.writeFile(abs(file), content);
};
const read = (file: string): Promise<string> => fs.readFile(abs(file), 'utf8');
const exists = (file: string): Promise<boolean> => fs.access(abs(file)).then(() => true, () => false);

async function seedLegacy(): Promise<void> {
  await put('.claudian/claudian-settings.json', '{"userName":"Example"}');
  await put(DEVICE_SESSION, '{"id":"s1"}');
  await put(LEGACY_MEMORY, '# memory');
  await put(LEGACY_PROJECT, JSON.stringify({ id: 'p1', memoryPath: '.claudian/projects/p1-slug/MEMORY.md' }));
}

beforeEach(async () => {
  configureStoragePaths(STANDARD_PLUGIN_FOLDER);
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'claudian-legacy-migration-'));
  const app = new App();
  app.vault.adapter = {
    exists: (file: string) => exists(file),
    read: (file: string) => read(file),
    write: (file: string, data: string) => fs.writeFile(abs(file), data),
    mkdir: (file: string) => fs.mkdir(abs(file), { recursive: true }),
    list: async (folder: string) => {
      const entries = await fs.readdir(abs(folder), { withFileTypes: true });
      return {
        files: entries.filter(entry => entry.isFile()).map(entry => `${folder}/${entry.name}`),
        folders: entries.filter(entry => entry.isDirectory()).map(entry => `${folder}/${entry.name}`),
      };
    },
  } as unknown as App['vault']['adapter'];
  adapter = new VaultFileAdapter(app);
});

afterEach(async () => {
  configureStoragePaths(STANDARD_PLUGIN_FOLDER);
  await fs.rm(root, { recursive: true, force: true });
});

describe('migrateLegacyStorage', () => {
  it('should copy settings, sessions and projects into the plugin folder', async () => {
    await seedLegacy();

    const result = await migrateLegacyStorage(adapter);

    expect(result).toEqual({ copied: 4, skipped: 0 });
    expect(await read(CLAUDIAN_SETTINGS_PATH)).toBe('{"userName":"Example"}');
    expect(await read(`${SESSIONS_PATH}/devices/device-a/s1.meta.json`)).toBe('{"id":"s1"}');
    expect(await read(`${PROJECTS_PATH}/p1-slug/MEMORY.md`)).toBe('# memory');
  });

  it('should point a copied project record at the copied memory file', async () => {
    await seedLegacy();

    await migrateLegacyStorage(adapter);

    expect(JSON.parse(await read(`${PROJECTS_PATH}/p1.json`)).memoryPath).toBe(`${PROJECTS_PATH}/p1-slug/MEMORY.md`);
  });

  it('should leave the legacy folder untouched', async () => {
    await seedLegacy();
    const before = await read(LEGACY_PROJECT);

    await migrateLegacyStorage(adapter);

    expect(await read(LEGACY_PROJECT)).toBe(before);
  });

  it('should keep the legacy session files after copying', async () => {
    await seedLegacy();

    await migrateLegacyStorage(adapter);

    expect(await exists(DEVICE_SESSION)).toBe(true);
  });

  it('should not overwrite a file that already exists in the plugin folder', async () => {
    await seedLegacy();
    await put(CLAUDIAN_SETTINGS_PATH, '{"userName":"Newer"}');

    await migrateLegacyStorage(adapter);

    expect(await read(CLAUDIAN_SETTINGS_PATH)).toBe('{"userName":"Newer"}');
  });

  it('should do nothing without a legacy folder', async () => {
    const result = await migrateLegacyStorage(adapter);

    expect(result).toEqual({ copied: 0, skipped: 0 });
    expect(await exists(PLUGIN_STORAGE_PATH)).toBe(false);
  });

  it('should write a marker after a complete run', async () => {
    await seedLegacy();

    await migrateLegacyStorage(adapter);

    expect(await exists(MARKER)).toBe(true);
  });

  it('should not copy back a session deleted after the migration', async () => {
    await seedLegacy();
    await migrateLegacyStorage(adapter);
    await fs.rm(abs(`${SESSIONS_PATH}/devices/device-a/s1.meta.json`));

    const result = await migrateLegacyStorage(adapter);

    expect(result.copied).toBe(0);
    expect(await exists(`${SESSIONS_PATH}/devices/device-a/s1.meta.json`)).toBe(false);
  });

  it('should keep the sources and write no marker when a copy fails', async () => {
    await seedLegacy();
    const failing = Object.create(adapter) as VaultFileAdapter;
    failing.write = vi.fn().mockRejectedValue(new Error('disk full'));

    await expect(migrateLegacyStorage(failing)).rejects.toThrow('disk full');

    expect(await exists(MARKER)).toBe(false);
    expect(await read(DEVICE_SESSION)).toBe('{"id":"s1"}');
  });

  it('should fill only the missing files when retried after a failure', async () => {
    await seedLegacy();
    const failing = Object.create(adapter) as VaultFileAdapter;
    failing.write = vi.fn().mockRejectedValue(new Error('disk full'));
    await expect(migrateLegacyStorage(failing)).rejects.toThrow();
    await put(CLAUDIAN_SETTINGS_PATH, '{"userName":"Example"}');

    const result = await migrateLegacyStorage(adapter);

    expect(result).toEqual({ copied: 3, skipped: 1 });
  });

  it('should fail when a copy cannot be verified', async () => {
    await seedLegacy();
    const lossy = Object.create(adapter) as VaultFileAdapter;
    lossy.write = async (file: string, content: string) => adapter.write(file, content.slice(0, -1));

    await expect(migrateLegacyStorage(lossy)).rejects.toThrow('could not verify');
  });

  it('should follow a configured plugin folder', async () => {
    configureStoragePaths('.config/plugins/kirodian');
    await seedLegacy();

    await migrateLegacyStorage(adapter);

    expect(await read('.config/plugins/kirodian/kirodian-settings.json')).toBe('{"userName":"Example"}');
  });
});

describe('configureStoragePaths', () => {
  it('should name the settings file after Kirodian', () => {
    expect(CLAUDIAN_SETTINGS_PATH).toBe('.obsidian/plugins/kirodian/kirodian-settings.json');
  });

  it('should reject an absolute plugin folder', () => {
    expect(() => configureStoragePaths('/abs/plugins/kirodian')).toThrow('vault-relative');
  });
});
