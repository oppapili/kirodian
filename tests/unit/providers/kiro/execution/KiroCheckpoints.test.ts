import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  appendKiroCheckpointTurn,
  inspectKiroCheckpoints,
  KiroCheckpointRecorder,
  truncateKiroCheckpointRecords,
} from '@/providers/kiro/execution/KiroCheckpoints';
import type { KiroCheckpointRecords } from '@/providers/kiro/types';

const SESSION = 'sess_1';

function snapshotUri(snapshotId: string, originalPath: string): string {
  const query = encodeURIComponent(`originalPath=${originalPath}&executionId=exec-1`);
  return `kiro-snapshot-v2://${SESSION}:${snapshotId}/?${query}`;
}

function completedWrite(path: string, checkpoint: Record<string, unknown>) {
  return {
    _meta: { kiro: { checkpoint: { local: pathToFileURL(path).href, ...checkpoint } } },
    sessionUpdate: 'tool_call_update',
    status: 'completed',
  };
}

describe('KiroCheckpointRecorder', () => {
  it('should record the file and the snapshot of what Kiro wrote', () => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe(completedWrite('/vault/a.md', {
      modified: snapshotUri('s2', 'a.md'),
      original: snapshotUri('s1', 'a.md'),
    }));

    expect(recorder.finish('user-1', false)).toEqual({
      files: [{ path: '/vault/a.md', snapshot: { originalPath: 'a.md', snapshotId: 's2' } }],
      userMessageId: 'user-1',
    });
  });

  it('should keep only the last write of a file within a turn', () => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe(completedWrite('/vault/a.md', { modified: snapshotUri('s2', 'a.md') }));
    recorder.observe(completedWrite('/vault/a.md', { modified: snapshotUri('s3', 'a.md') }));

    expect(recorder.finish('user-1', false)?.files).toEqual([
      { path: '/vault/a.md', snapshot: { originalPath: 'a.md', snapshotId: 's3' } },
    ]);
  });

  it('should record a removal as a file without a snapshot', () => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe(completedWrite('/vault/a.md', { original: snapshotUri('s1', 'a.md') }));

    expect(recorder.finish('user-1', false)?.files).toEqual([{ path: '/vault/a.md' }]);
  });

  it('should ignore a tool call that is not completed or has no checkpoint', () => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe({ ...completedWrite('/vault/a.md', { modified: snapshotUri('s2', 'a.md') }), status: 'in_progress' });
    recorder.observe({ _meta: { kiro: {} }, sessionUpdate: 'tool_call_update', status: 'completed' });

    expect(recorder.finish('user-1', false)).toEqual({ files: [], userMessageId: 'user-1' });
  });

  it.each([
    ['a multi-file change', { fileChanges: [{ file: 'a.md' }] }],
    ['a snapshot reference it cannot read', { modified: 'kiro-snapshot://other' }],
    ['a tool call with no reference at all', {}],
  ])('should mark the turn unverifiable for %s', (_name, checkpoint) => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe(completedWrite('/vault/a.md', checkpoint));

    expect(recorder.finish('user-1', false)?.unverifiable).toBe(true);
  });

  it('should mark a turn that ended without a user message id as unverifiable', () => {
    const recorder = new KiroCheckpointRecorder();
    recorder.observe(completedWrite('/vault/a.md', { modified: snapshotUri('s2', 'a.md') }));

    expect(recorder.finish(undefined, false)).toMatchObject({ unverifiable: true, userMessageId: '' });
  });

  it('should leave no entry for an empty turn that had no id', () => {
    expect(new KiroCheckpointRecorder().finish(undefined, false)).toBeUndefined();
  });

  it('should mark a cancelled or failed turn as unverifiable even without writes', () => {
    expect(new KiroCheckpointRecorder().finish(undefined, true)).toMatchObject({ unverifiable: true });
  });
});

describe('Kiro checkpoint records', () => {
  const turn = (id: string) => ({ files: [], userMessageId: id });

  it('should start over when the records belong to another session', () => {
    const old: KiroCheckpointRecords = { sessionId: 'other', turns: [turn('old')] };
    expect(appendKiroCheckpointTurn(old, SESSION, turn('new'))).toEqual({ sessionId: SESSION, turns: [turn('new')] });
  });

  it('should drop the target turn and every later one when truncating', () => {
    const records: KiroCheckpointRecords = { sessionId: SESSION, turns: [turn('u1'), turn('u2'), turn('u3')] };
    expect(truncateKiroCheckpointRecords(records, 'u2').turns).toEqual([turn('u1')]);
  });
});

describe('inspectKiroCheckpoints', () => {
  let directory: string;
  let vault: string;
  const note = () => join(vault, 'a.md');

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kiro-checkpoint-'));
    vault = join(directory, 'vault');
    await mkdir(vault, { recursive: true });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function writeSnapshot(snapshotId: string, originalPath: string, content: string): Promise<void> {
    const file = join(directory, 'snapshots', snapshotId, originalPath);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, content);
  }

  function records(...turns: KiroCheckpointRecords['turns']): KiroCheckpointRecords {
    return { sessionId: SESSION, turns };
  }

  const inspect = (recordList: KiroCheckpointRecords | undefined, userMessageId = 'u1') => inspectKiroCheckpoints({
    records: recordList,
    sessionDirectory: directory,
    sessionId: SESSION,
    userMessageId,
  });

  const wrote = (snapshotId: string, path = note()) => ({
    path,
    snapshot: { originalPath: 'a.md', snapshotId },
  });

  it('should allow the rewind when the file still holds what Kiro last wrote', async () => {
    await writeSnapshot('s2', 'a.md', 'two');
    await writeFile(note(), 'two');

    await expect(inspect(records({ files: [wrote('s2')], userMessageId: 'u1' })))
      .resolves.toEqual({ ok: true, files: [note()] });
  });

  it('should stop and name the file when the user edited it after Kiro wrote it', async () => {
    await writeSnapshot('s2', 'a.md', 'two');
    await writeFile(note(), 'two plus my edit');

    await expect(inspect(records({ files: [wrote('s2')], userMessageId: 'u1' })))
      .resolves.toEqual({ ok: false, reason: 'conflicts', paths: [note()] });
  });

  it('should compare against the last write across turns, not the first', async () => {
    await writeSnapshot('s2', 'a.md', 'two');
    await writeSnapshot('s3', 'a.md', 'three');
    await writeFile(note(), 'three');

    await expect(inspect(records(
      { files: [wrote('s2')], userMessageId: 'u1' },
      { files: [wrote('s3')], userMessageId: 'u2' },
    ))).resolves.toMatchObject({ ok: true });
  });

  it('should ignore turns before the target', async () => {
    await writeSnapshot('s2', 'a.md', 'two');
    await writeFile(note(), 'edited later by me');

    await expect(inspect(records(
      { files: [wrote('s2')], userMessageId: 'u1' },
      { files: [], userMessageId: 'u2' },
    ), 'u2')).resolves.toEqual({ ok: true, files: [] });
  });

  it('should stop when the file was deleted by the user', async () => {
    await writeSnapshot('s2', 'a.md', 'two');

    await expect(inspect(records({ files: [wrote('s2')], userMessageId: 'u1' })))
      .resolves.toMatchObject({ ok: false, reason: 'conflicts' });
  });

  it('should stop when the snapshot cannot be read', async () => {
    await writeFile(note(), 'two');

    await expect(inspect(records({ files: [wrote('missing')], userMessageId: 'u1' })))
      .resolves.toMatchObject({ ok: false, reason: 'conflicts' });
  });

  it('should refuse a snapshot path that leaves the snapshot directory', async () => {
    await writeFile(note(), 'two');
    await writeFile(join(directory, 'outside.md'), 'two');

    await expect(inspect(records({
      files: [{ path: note(), snapshot: { originalPath: '../../outside.md', snapshotId: 's2' } }],
      userMessageId: 'u1',
    }))).resolves.toMatchObject({ ok: false, reason: 'conflicts' });
  });

  it('should stop when Kiro removed the file and the user recreated it', async () => {
    await writeFile(note(), 'mine');

    await expect(inspect(records({ files: [{ path: note() }], userMessageId: 'u1' })))
      .resolves.toMatchObject({ ok: false, reason: 'conflicts' });
  });

  it('should allow the rewind when Kiro removed the file and it is still gone', async () => {
    await expect(inspect(records({ files: [{ path: note() }], userMessageId: 'u1' })))
      .resolves.toMatchObject({ ok: true });
  });

  it('should stop with no record for a prompt that was never recorded', async () => {
    await expect(inspect(records({ files: [], userMessageId: 'u9' }))).resolves.toEqual({ ok: false, reason: 'no-record' });
  });

  it('should stop with no record when there are no records or they belong to another session', async () => {
    await expect(inspect(undefined)).resolves.toEqual({ ok: false, reason: 'no-record' });
    await expect(inspect({ sessionId: 'other', turns: [{ files: [], userMessageId: 'u1' }] }))
      .resolves.toEqual({ ok: false, reason: 'no-record' });
  });

  it('should stop when a turn from the target on could not be verified', async () => {
    await expect(inspect(records(
      { files: [], userMessageId: 'u1' },
      { files: [], unverifiable: true, userMessageId: '' },
    ))).resolves.toEqual({ ok: false, reason: 'unverifiable' });
  });
});
