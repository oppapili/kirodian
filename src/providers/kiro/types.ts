import * as path from 'path';

/** The kiro-cli ACP engine that created a session. A missing value means V2. */
export type KiroEngine = 'v2' | 'v3';

/** Stored `permissionMode` of Accept file changes: file edits run without asking, everything else asks. */
export const KIRO_ACCEPT_EDITS_MODE = 'accept-edits';

export interface KiroProviderState {
  checkpoints?: KiroCheckpointRecords;
  engine?: KiroEngine;
  forkSource?: KiroForkSource;
  forkSourceSessionDirectory?: string;
  nativeConversationContextEstablished?: boolean;
  sessionDirectory?: string;
}

/** The snapshot kiro-cli kept of one file, under `<sessionDirectory>/snapshots/<snapshotId>/<originalPath>`. */
export interface KiroCheckpointSnapshot {
  originalPath: string;
  snapshotId: string;
}

/** What Kiro last wrote to one file in a turn; no `snapshot` means Kiro removed the file. */
export interface KiroCheckpointFile {
  path: string;
  snapshot?: KiroCheckpointSnapshot;
}

/** One finished turn. `unverifiable` marks a turn whose file changes Kirodian could not record. */
export interface KiroCheckpointTurn {
  files: KiroCheckpointFile[];
  unverifiable?: true;
  userMessageId: string;
}

/** Turn records of one native session, oldest first. Records of another session are ignored. */
export interface KiroCheckpointRecords {
  sessionId: string;
  turns: KiroCheckpointTurn[];
}

export interface KiroForkSource {
  resumeAt: string;
  sessionId: string;
}

export function parseKiroProviderState(value: unknown): KiroProviderState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const record = value as Record<string, unknown>;
  const checkpoints = parseCheckpointRecords(record.checkpoints);
  const engine = record.engine === 'v2' || record.engine === 'v3' ? record.engine : undefined;
  const forkSource = parseForkSource(record.forkSource);
  const forkSourceSessionDirectory = parseAbsolutePath(record.forkSourceSessionDirectory);
  const nativeConversationContextEstablished = typeof record.nativeConversationContextEstablished
    === 'boolean'
    ? record.nativeConversationContextEstablished
    : undefined;
  const sessionDirectory = parseAbsolutePath(record.sessionDirectory);
  return {
    ...(checkpoints ? { checkpoints } : {}),
    ...(engine ? { engine } : {}),
    ...(forkSource ? { forkSource } : {}),
    ...(forkSourceSessionDirectory ? { forkSourceSessionDirectory } : {}),
    ...(nativeConversationContextEstablished !== undefined
      ? { nativeConversationContextEstablished }
      : {}),
    ...(sessionDirectory ? { sessionDirectory } : {}),
  };
}

export function buildKiroProviderState(
  sessionDirectory?: string | null,
): KiroProviderState | undefined {
  return buildPersistedKiroProviderState({ sessionDirectory: sessionDirectory ?? undefined });
}

export function buildPersistedKiroProviderState(
  state: KiroProviderState,
): KiroProviderState | undefined {
  const persisted = parseKiroProviderState(state);
  return Object.keys(persisted).length > 0 ? persisted : undefined;
}

function parseCheckpointRecords(value: unknown): KiroCheckpointRecords | undefined {
  if (!isPlainRecord(value) || !Array.isArray(value.turns)) return undefined;
  const sessionId = normalizeOpaqueString(value.sessionId);
  if (!sessionId) return undefined;
  const turns: KiroCheckpointTurn[] = [];
  for (const raw of value.turns) {
    if (!isPlainRecord(raw) || typeof raw.userMessageId !== 'string' || !Array.isArray(raw.files)) {
      return undefined;
    }
    const files: KiroCheckpointFile[] = [];
    for (const file of raw.files) {
      if (!isPlainRecord(file) || typeof file.path !== 'string' || !file.path) return undefined;
      if (file.snapshot === undefined) {
        files.push({ path: file.path });
        continue;
      }
      const snapshot = file.snapshot;
      if (
        !isPlainRecord(snapshot)
        || typeof snapshot.snapshotId !== 'string' || !snapshot.snapshotId
        || typeof snapshot.originalPath !== 'string' || !snapshot.originalPath
      ) return undefined;
      files.push({
        path: file.path,
        snapshot: { originalPath: snapshot.originalPath, snapshotId: snapshot.snapshotId },
      });
    }
    turns.push({
      files,
      ...(raw.unverifiable === true ? { unverifiable: true as const } : {}),
      userMessageId: raw.userMessageId,
    });
  }
  return { sessionId, turns };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseForkSource(value: unknown): KiroForkSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const sessionId = normalizeOpaqueString(record.sessionId);
  const resumeAt = normalizeOpaqueString(record.resumeAt);
  return sessionId && resumeAt ? { resumeAt, sessionId } : undefined;
}

function parseAbsolutePath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return isAbsolutePath(normalized) ? normalized : undefined;
}

function normalizeOpaqueString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isAbsolutePath(value: string): boolean {
  return Boolean(value) && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value));
}
