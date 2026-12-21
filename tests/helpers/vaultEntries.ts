import { TFile, TFolder } from 'obsidian';

/** A Vault file at `path`; the real Obsidian types take no constructor arguments. */
export function vaultFile(path: string): TFile {
  const name = path.split('/').pop() ?? '';
  return Object.assign(new TFile(), {
    path, name, basename: name.replace(/\.[^.]+$/, ''), extension: name.split('.').pop() ?? '',
  });
}

/** A Vault folder at `path`. */
export function vaultFolder(path: string): TFolder {
  return Object.assign(new TFolder(), { path, name: path.split('/').pop() ?? '' });
}
