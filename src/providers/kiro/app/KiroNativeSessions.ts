import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { ACPInitializeResponse } from '../../acp';
import type { KiroExecutionNativeFactory } from '../execution/KiroExecutionBackend';
import { advertisesKiroSessionListAndDelete } from '../runtime/KiroEngine';
import {
  DEFAULT_KIRO_NATIVE_FACTORY,
  type KiroLaunchResolver,
  withKiroV3Connection,
} from './KiroV3Connection';

/** One session in kiro-cli's V3 store, as `session/list` reports it. */
export interface KiroNativeSession {
  cwd: string;
  sessionId: string;
  title: string;
  /** Epoch milliseconds; 0 when the CLI sent no readable time. */
  updatedAt: number;
}

/** Thrown before any request is sent when a session id is not one this client saved. */
export class KiroSessionNotOwnedError extends Error {
  constructor(readonly sessionId: string) {
    super('Refusing to delete a kiro-cli session that this client did not create.');
    this.name = 'KiroSessionNotOwnedError';
  }
}

export interface KiroNativeSessionService {
  /** Lists the V3 sessions of every working directory, newest first. */
  list(): Promise<KiroNativeSession[]>;
  /**
   * Deletes one V3 session, only when `ownedSessionIds` (the ids this client saved) contains it.
   * The check runs here, right before the request, so no caller can skip it.
   */
  deleteOwned(sessionId: string, ownedSessionIds: ReadonlySet<string>): Promise<void>;
}

/**
 * Lists and deletes sessions in kiro-cli's V3 store through a short-lived V3 process. Both calls
 * need `initialize` to advertise `sessionCapabilities.list` and `.delete`.
 * shortcut: follows no `nextCursor` (3.10.2 returned every session in one reply), upgrade when a
 * CLI starts paging.
 */
export function createKiroNativeSessionService(
  host: ProviderRuntimeHost,
  nativeFactory: KiroExecutionNativeFactory = DEFAULT_KIRO_NATIVE_FACTORY,
  resolveLaunch?: KiroLaunchResolver,
): KiroNativeSessionService {
  const cwd = () => host.workingDirectory ?? process.cwd();
  const assertAdvertised = (initialized: ACPInitializeResponse | undefined) => {
    if (!advertisesKiroSessionListAndDelete(initialized)) {
      throw new Error('This kiro-cli does not advertise session list and delete (V3 only).');
    }
  };
  return {
    async list() {
      return withKiroV3Connection(host, cwd(), nativeFactory, resolveLaunch, async (native, initialized) => {
        assertAdvertised(initialized);
        if (!native.listSessions) throw new Error('kiro-cli session list is unavailable.');
        const { sessions } = await native.listSessions({});
        return (Array.isArray(sessions) ? sessions : [])
          .filter(entry => typeof entry?.sessionId === 'string' && entry.sessionId.length > 0)
          .map(entry => ({
            cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
            sessionId: entry.sessionId,
            title: typeof entry.title === 'string' ? entry.title : '',
            updatedAt: Number.isFinite(Date.parse(entry.updatedAt ?? '')) ? Date.parse(entry.updatedAt ?? '') : 0,
          }))
          .sort((a, b) => b.updatedAt - a.updatedAt);
      });
    },
    async deleteOwned(sessionId, ownedSessionIds) {
      if (!ownedSessionIds.has(sessionId)) throw new KiroSessionNotOwnedError(sessionId);
      await withKiroV3Connection(host, cwd(), nativeFactory, resolveLaunch, async (native, initialized) => {
        assertAdvertised(initialized);
        if (!native.deleteSession) throw new Error('kiro-cli session delete is unavailable.');
        await native.deleteSession({ sessionId });
      });
    },
  };
}
