import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type {
  KiroCheckpointFile,
  KiroCheckpointRecords,
  KiroCheckpointSnapshot,
  KiroCheckpointTurn,
} from '../types';

/**
 * V3 restores files and the conversation in one call. The method is not listed in
 * `initialize` `extensionMethods` (unpublished); it was confirmed on kiro-cli 3.13.0 only.
 */
export const KIRO_CHECKPOINT_REVERT_METHOD = '_kiro/checkpoint/revertMultiple';

// shortcut: the oldest turns are dropped past this many, which makes them impossible to rewind to.
const MAX_RECORDED_TURNS = 500;

const SNAPSHOT_URI = /^kiro-snapshot-v2:\/\/[^:/?#]+:([^/?#]+)\/?\?(.+)$/u;

/** Parses `kiro-snapshot-v2://<sessionId>:<snapshotId>/?originalPath=<path>&...` (query percent-encoded once more). */
function parseSnapshotUri(uri: unknown): KiroCheckpointSnapshot | undefined {
  if (typeof uri !== 'string') return undefined;
  const match = SNAPSHOT_URI.exec(uri);
  if (!match) return undefined;
  let originalPath: string | null;
  try {
    originalPath = new URLSearchParams(decodeURIComponent(match[2])).get('originalPath');
  } catch {
    return undefined;
  }
  return originalPath ? { originalPath, snapshotId: match[1] } : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Collects what Kiro's built-in file tools wrote during one turn. Tools that kiro-cli does not
 * track (shell, MCP) carry no checkpoint metadata and never appear here.
 */
export class KiroCheckpointRecorder {
  #files = new Map<string, KiroCheckpointFile>();
  #unverifiable = false;

  /** Observes one `session/update`; only a completed tool call with checkpoint metadata counts. */
  observe(update: { sessionUpdate?: string; status?: string | null; _meta?: unknown }): void {
    if (update.sessionUpdate !== 'tool_call_update' || update.status !== 'completed') return;
    const kiro = isRecord(update._meta) ? update._meta.kiro : undefined;
    const checkpoint = isRecord(kiro) ? kiro.checkpoint : undefined;
    if (!isRecord(checkpoint)) return;
    // A multi-file change has no per-file `modified` reference that was confirmed.
    if (checkpoint.fileChanges !== undefined) {
      this.#unverifiable = true;
      return;
    }
    let path: string | undefined;
    try {
      path = typeof checkpoint.local === 'string' ? fileURLToPath(checkpoint.local) : undefined;
    } catch {
      path = undefined;
    }
    if (!path) {
      this.#unverifiable = true;
      return;
    }
    if (checkpoint.modified === undefined) {
      // Only a removal leaves no `modified`; a tool call with neither reference cannot be checked.
      if (checkpoint.original === undefined) this.#unverifiable = true;
      else this.#files.set(path, { path });
      return;
    }
    const snapshot = parseSnapshotUri(checkpoint.modified);
    if (!snapshot) {
      this.#unverifiable = true;
      return;
    }
    this.#files.set(path, { path, snapshot });
  }

  /**
   * Finishes the turn. A turn that ended without a user message id, or that failed or was
   * cancelled (`gap`), cannot be a rewind target; if it may have changed files it blocks every
   * rewind that reaches past it.
   */
  finish(userMessageId: string | undefined, gap: boolean): KiroCheckpointTurn | undefined {
    const files = [...this.#files.values()];
    const unverifiable = this.#unverifiable || gap || !userMessageId;
    if (!userMessageId && files.length === 0 && !this.#unverifiable && !gap) return undefined;
    return {
      files,
      ...(unverifiable ? { unverifiable: true as const } : {}),
      userMessageId: userMessageId ?? '',
    };
  }
}

/** Appends a turn to the records of `sessionId`, starting over when they belong to another session. */
export function appendKiroCheckpointTurn(
  records: KiroCheckpointRecords | undefined,
  sessionId: string,
  turn: KiroCheckpointTurn,
): KiroCheckpointRecords {
  const turns = records?.sessionId === sessionId ? records.turns : [];
  return { sessionId, turns: [...turns, turn].slice(-MAX_RECORDED_TURNS) };
}

/** Drops the target turn and every later one after a rewind. */
export function truncateKiroCheckpointRecords(
  records: KiroCheckpointRecords,
  userMessageId: string,
): KiroCheckpointRecords {
  const index = records.turns.findIndex(turn => turn.userMessageId === userMessageId);
  return index < 0 ? records : { sessionId: records.sessionId, turns: records.turns.slice(0, index) };
}

export type KiroCheckpointVerdict =
  | { ok: true; files: string[] }
  | { ok: false; reason: 'no-record' }
  | { ok: false; reason: 'unverifiable' }
  | { ok: false; reason: 'conflicts'; paths: string[] };

/**
 * Decides whether a rewind to before `userMessageId` is safe. Every file Kiro wrote from that
 * turn on must still hold exactly what Kiro last wrote (or still be absent when Kiro removed it);
 * anything else, including an unreadable file or snapshot, stops the rewind so no edit is lost.
 */
export async function inspectKiroCheckpoints(args: {
  records: KiroCheckpointRecords | undefined;
  sessionDirectory: string;
  sessionId: string;
  userMessageId: string;
}): Promise<KiroCheckpointVerdict> {
  const { records, sessionDirectory, sessionId, userMessageId } = args;
  if (!userMessageId || !records || records.sessionId !== sessionId) {
    return { ok: false, reason: 'no-record' };
  }
  const index = records.turns.findIndex(turn => turn.userMessageId === userMessageId);
  if (index < 0) return { ok: false, reason: 'no-record' };
  const turns = records.turns.slice(index);
  if (turns.some(turn => turn.unverifiable)) return { ok: false, reason: 'unverifiable' };

  const latest = new Map<string, KiroCheckpointFile>();
  for (const turn of turns) for (const file of turn.files) latest.set(file.path, file);

  const conflicts: string[] = [];
  for (const file of latest.values()) {
    if (!(await matchesLastWrite(file, sessionDirectory))) conflicts.push(file.path);
  }
  return conflicts.length > 0
    ? { ok: false, reason: 'conflicts', paths: conflicts }
    : { ok: true, files: [...latest.keys()] };
}

async function matchesLastWrite(file: KiroCheckpointFile, sessionDirectory: string): Promise<boolean> {
  if (!file.snapshot) return isMissing(file.path);
  const current = await readText(file.path);
  const snapshotPath = resolveSnapshotPath(sessionDirectory, file.snapshot);
  if (current === null || !snapshotPath) return false;
  const expected = await readText(snapshotPath);
  return expected !== null && expected === current;
}

/** True only when the file does not exist; an unreadable file is not missing. */
async function isMissing(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Reads a UTF-8 file; `null` means missing or unreadable. */
async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

function resolveSnapshotPath(sessionDirectory: string, snapshot: KiroCheckpointSnapshot): string | null {
  const root = resolve(sessionDirectory, 'snapshots', snapshot.snapshotId);
  const target = resolve(join(root, snapshot.originalPath));
  const inside = relative(root, target);
  return inside && !inside.startsWith('..') && !isAbsolute(inside) ? target : null;
}
