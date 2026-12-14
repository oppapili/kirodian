import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseKiroExportResult } from '@/providers/kiro/execution/KiroSessionActions';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kirodian-export-test-'));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

describe('Kiro export artifact', () => {
  it('should delete the zip and its kiro-exports directory on discard', async () => {
    const dir = join(root, 'kiro-exports-AbC123');
    mkdirSync(dir);
    const zip = join(dir, 'kiro-session-sess_1.zip');
    writeFileSync(zip, 'zip');

    await parseKiroExportResult({ success: true, filePath: zip }).discard();

    expect(existsSync(dir)).toBe(false);
  });

  it('should keep the directory when it holds another file', async () => {
    const dir = join(root, 'kiro-exports-AbC123');
    mkdirSync(dir);
    const zip = join(dir, 'kiro-session-sess_1.zip');
    writeFileSync(zip, 'zip');
    writeFileSync(join(dir, 'other.txt'), 'keep');

    await parseKiroExportResult({ success: true, filePath: zip }).discard();

    expect(existsSync(join(dir, 'other.txt'))).toBe(true);
  });

  it('should not fail when the zip is already gone', async () => {
    const dir = join(root, 'kiro-exports-AbC123');
    mkdirSync(dir);
    const artifact = parseKiroExportResult({ success: true, filePath: join(dir, 'kiro-session-sess_1.zip') });

    await expect(artifact.discard()).resolves.toBeUndefined();
  });
});
