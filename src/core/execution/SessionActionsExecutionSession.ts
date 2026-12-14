import type { UsageInfo } from '../types';
import type { ProviderExecutionSession } from './ProviderExecutionSession';

/** Session-level operations a provider may offer outside a turn. */
export type SessionAction = 'compact' | 'export';

/** A provider-written export file; the caller saves it, then calls `discard`. */
export interface SessionExportArtifact {
  readonly filePath: string;
  /** Removes the provider's temporary copy. Safe to call after a failed or cancelled save. */
  discard(): Promise<void>;
}

export interface SessionCompactResult {
  /** The context usage after compaction, when the provider reported it. */
  readonly usage?: UsageInfo;
}

/**
 * Independent capability contract: providers omit it, or report no
 * `availableSessionActions`, when their engine cannot compact or export.
 */
export interface SessionActionsExecutionSession {
  /** Actions usable now; empty until the provider has advertised support. */
  readonly availableSessionActions: readonly SessionAction[];
  compactSession(): Promise<SessionCompactResult>;
  exportSession(): Promise<SessionExportArtifact>;
}

export function isSessionActionsExecutionSession(
  session: ProviderExecutionSession,
): session is ProviderExecutionSession & SessionActionsExecutionSession {
  const candidate = session as Partial<SessionActionsExecutionSession>;
  return Array.isArray(candidate.availableSessionActions)
    && typeof candidate.compactSession === 'function'
    && typeof candidate.exportSession === 'function';
}
