import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { KiroExecutionNativeFactory } from '../execution/KiroExecutionBackend';
import { type KiroReplayHistoryLoader } from '../history/KiroConversationHistoryService';
import { loadKiroSessionReplay } from '../history/KiroReplayHistory';
import {
  DEFAULT_KIRO_NATIVE_FACTORY,
  type KiroLaunchResolver,
  withKiroV3Connection,
} from './KiroV3Connection';

/**
 * Builds the loader that restores a V3 conversation: it starts a short-lived V3 `kiro-cli acp`
 * process, runs `session/load` and keeps the conversation V3 replays during it.
 */
export function createKiroReplayLoader(
  host: ProviderRuntimeHost,
  nativeFactory: KiroExecutionNativeFactory = DEFAULT_KIRO_NATIVE_FACTORY,
  resolveLaunch?: KiroLaunchResolver,
): KiroReplayHistoryLoader {
  return async (sessionId, vaultPath) => {
    const cwd = vaultPath ?? host.workingDirectory ?? process.cwd();
    return withKiroV3Connection(host, cwd, nativeFactory, resolveLaunch, async native => {
      const { history } = await loadKiroSessionReplay(native, { cwd, mcpServers: [], sessionId });
      return history;
    });
  };
}
