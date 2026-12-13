import { rmdir, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

import type { SessionAction, SessionExportArtifact } from '../../../core/execution';
import type { ACPInitializeResponse } from '../../acp';

/** V3 extension methods behind each session action. */
export const KIRO_SESSION_ACTION_METHODS = {
  compact: '_kiro/session/compact',
  export: '_kiro/session/export',
} as const satisfies Record<SessionAction, string>;

/**
 * Reads the extension methods V3 advertises in `agentCapabilities._meta.kiro.extensionMethods`.
 * V2 advertises none, so its set is empty and no session action is offered.
 */
export function readKiroExtensionMethods(response: ACPInitializeResponse | void): ReadonlySet<string> {
  const kiro = response?.agentCapabilities?._meta?.kiro;
  const methods = typeof kiro === 'object' && kiro !== null
    ? (kiro as { extensionMethods?: unknown }).extensionMethods
    : undefined;
  return new Set(Array.isArray(methods) ? methods.filter((m): m is string => typeof m === 'string') : []);
}

/** Only actions whose method the CLI advertised are usable. */
export function resolveKiroSessionActions(methods: ReadonlySet<string>): readonly SessionAction[] {
  return (Object.keys(KIRO_SESSION_ACTION_METHODS) as SessionAction[])
    .filter(action => methods.has(KIRO_SESSION_ACTION_METHODS[action]));
}

/** Reads `{ success: true }` from `_kiro/session/compact`; anything else is a failed compaction. */
export function assertKiroCompactSucceeded(result: unknown): void {
  if (!isRecord(result) || result.success !== true) {
    throw new Error('Kiro did not confirm the session compaction.');
  }
}

/**
 * Reads `{ success, filePath }` from `_kiro/session/export` and wraps the file in an artifact.
 * `discard` deletes only the zip and its empty `kiro-exports-*` directory, and only when the
 * path has the shape kiro-cli writes, so a malformed response can never delete anything else.
 */
export function parseKiroExportResult(result: unknown): SessionExportArtifact {
  const filePath = isRecord(result) && result.success === true ? result.filePath : undefined;
  if (typeof filePath !== 'string' || !isKiroExportPath(filePath)) {
    throw new Error('Kiro did not return an export file.');
  }
  return {
    filePath,
    discard: async () => {
      await unlink(filePath).catch(ignoreMissing);
      await rmdir(dirname(filePath)).catch(() => undefined);
    },
  };
}

function isKiroExportPath(filePath: string): boolean {
  return /^kiro-session-.+\.zip$/u.test(basename(filePath))
    && basename(dirname(filePath)).startsWith('kiro-exports-');
}

function ignoreMissing(error: unknown): void {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
