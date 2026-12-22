import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { KiroExecutionNativeFactory } from '../execution/KiroExecutionBackend';
import {
  KIRO_PERMISSIONS_LIST_METHOD,
  type KiroPermissionRule,
  parseKiroPermissionRules,
} from '../runtime/KiroPermissionRules';
import {
  DEFAULT_KIRO_NATIVE_FACTORY,
  type KiroLaunchResolver,
  withKiroV3Connection,
} from './KiroV3Connection';

export type KiroPermissionRulesResult =
  | { kind: 'noSession' }
  | { kind: 'rules'; rules: KiroPermissionRule[] }
  | { kind: 'unexpected' }
  | { kind: 'failed'; message: string };

export interface KiroPermissionRulesService {
  /** Reads the rules the latest known V3 session loaded. Never throws. */
  load(): Promise<KiroPermissionRulesResult>;
}

/**
 * Reads the permission rules of a V3 session through a short-lived V3 process: it loads the
 * session (`session/load`) and calls the unpublished
 * `_kiro/permissions/list`, which needs a session id. A new session is not created because
 * it would stay in kiro-cli's session list. Without a known session nothing is started.
 */
export function createKiroPermissionRulesService(
  host: ProviderRuntimeHost,
  getSessionId: () => string | undefined,
  nativeFactory: KiroExecutionNativeFactory = DEFAULT_KIRO_NATIVE_FACTORY,
  resolveLaunch?: KiroLaunchResolver,
): KiroPermissionRulesService {
  return {
    async load() {
      const sessionId = getSessionId();
      if (!sessionId) return { kind: 'noSession' };
      const cwd = host.workingDirectory ?? process.cwd();
      try {
        return await withKiroV3Connection(host, cwd, nativeFactory, resolveLaunch, async native => {
          if (!native.callExtension || !native.listSessions) throw new Error('kiro-cli extension calls are unavailable.');
          // `session/load` of an id kiro-cli does not know creates an empty session (seen on 3.13.0),
          // so a session that was deleted since is answered as unknown instead of being loaded.
          const { sessions } = await native.listSessions({});
          if (!Array.isArray(sessions) || !sessions.some(entry => entry?.sessionId === sessionId)) {
            return { kind: 'noSession' };
          }
          await native.loadSession({ cwd, mcpServers: [], sessionId });
          const rules = parseKiroPermissionRules(
            await native.callExtension(KIRO_PERMISSIONS_LIST_METHOD, { sessionId }),
          );
          return rules ? { kind: 'rules', rules } : { kind: 'unexpected' };
        });
      } catch (error) {
        return { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
