import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { testDate } from '@test/helpers/testClock';
import type { App } from 'obsidian';

import { type ProjectFileAdapter, ProjectStore } from '@/app/projects/ProjectStore';
import { PROJECTS_PATH } from '@/core/bootstrap/storagePaths';
import { VaultFileAdapter } from '@/core/storage/VaultFileAdapter';

it('loads valid projects beside dangling record links, dropping an unknown color, without rewriting or deleting files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'claudian-project-list-'));
  const resolve = (relative: string) => path.join(root, ...relative.split('/'));
  const adapter = {
    getBasePath: () => root,
    read: (relative: string) => fs.readFile(resolve(relative), 'utf8'),
    // The desktop host stats entries through symlinks; one dangling link rejects a normal list.
    list: async (relative: string) => {
      const names = await fs.readdir(resolve(relative));
      const entries = await Promise.all(names.map(async name => ({
        name, stat: await fs.stat(resolve(`${relative}/${name}`)),
      })));
      return {
        files: entries.filter(entry => entry.stat.isFile()).map(entry => `${relative}/${entry.name}`),
        folders: entries.filter(entry => entry.stat.isDirectory()).map(entry => `${relative}/${entry.name}`),
      };
    },
  };
  const files = new VaultFileAdapter({ vault: { adapter } } as unknown as App);
  const record = {
    id: 'valid-project', name: 'Release', instructions: 'Ship it',
    memoryPath: 'Release/MEMORY.md', isPinned: false, isArchived: false, createdAt: testDate().getTime(),
  };
  const brokenLink = `${PROJECTS_PATH}/broken-project.json`;
  try {
    await fs.mkdir(resolve(PROJECTS_PATH), { recursive: true });
    // A color outside the theme palette, as a hand edit or a newer version could leave, loads as no color.
    const stored = JSON.stringify({ ...record, color: 'chartreuse' });
    await fs.writeFile(resolve(`${PROJECTS_PATH}/${record.id}.json`), stored);
    await fs.symlink(resolve('missing-project.json'), resolve(brokenLink), 'file');

    const loaded = await new ProjectStore(files).load();
    expect(loaded).toEqual({ records: [record], invalidCount: 1 });
    expect((await fs.lstat(resolve(brokenLink))).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(resolve(`${PROJECTS_PATH}/${record.id}.json`), 'utf8')).toBe(stored);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

describe('project icon and color persistence', () => {
  function memoryStore() {
    const files = new Map<string, string>();
    const adapter = {
      ensureManagedFolder: async () => {},
      verifyManagedPath: async () => true,
      listManagedFolderEntries: async () => [...files.keys()].map(p => ({ path: p, type: 'file' as const })),
      readManagedFile: async (p: string) => files.get(p) ?? '',
      writeManagedFile: async (p: string, content: string) => { files.set(p, content); },
      removeManagedFile: async (p: string) => { files.delete(p); },
    } as unknown as ProjectFileAdapter;
    return { files, store: new ProjectStore(adapter) };
  }
  const legacyJson = {
    id: 'old-project', name: 'Old', instructions: 'x', memoryPath: 'Old/MEMORY.md',
    isPinned: true, isArchived: false, createdAt: testDate().getTime(),
  };

  it('loads a record saved before icons and colors existed, with neither field, and saves it back without them', async () => {
    const { files, store } = memoryStore();
    files.set(`${PROJECTS_PATH}/old-project.json`, JSON.stringify(legacyJson));

    const { records, invalidCount } = await store.load();
    expect(invalidCount).toBe(0);
    expect(records).toEqual([legacyJson]);
    expect('icon' in records[0]).toBe(false);
    expect('color' in records[0]).toBe(false);

    await store.save(records[0]);
    expect(JSON.parse(files.get(`${PROJECTS_PATH}/old-project.json`)!)).toEqual(legacyJson);
  });

  it('round-trips an icon and a theme color', async () => {
    const { store } = memoryStore();
    await store.save({ ...legacyJson, icon: 'rocket', color: 'blue' });
    expect((await store.load()).records).toEqual([{ ...legacyJson, icon: 'rocket', color: 'blue' }]);
  });
});
