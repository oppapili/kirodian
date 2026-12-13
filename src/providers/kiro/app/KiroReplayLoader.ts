import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { KiroExecutionNativeFactory } from '../execution/KiroExecutionBackend';
import { KiroExecutionNativeConnectionImpl } from '../execution/KiroExecutionNativeConnection';
import { type KiroReplayHistoryLoader } from '../history/KiroConversationHistoryService';
import { loadKiroSessionReplay } from '../history/KiroReplayHistory';
import {
  type KiroACPLaunch,
  type KiroACPLaunchContext,
  resolveKiroACPLaunch,
} from '../runtime/KiroACPLaunchArgs';
import { resolveKiroInitializedEngine } from '../runtime/KiroEngine';
import { buildKiroRuntimeEnv } from '../runtime/KiroRuntimeEnvironment';

const DEFAULT_NATIVE_FACTORY: KiroExecutionNativeFactory = {
  create: options => new KiroExecutionNativeConnectionImpl(options),
};

/**
 * Builds the loader that restores a V3 conversation: it starts a short-lived V3 `kiro-cli acp`
 * process, runs `session/load` and keeps the conversation V3 replays during it. The V3 engine
 * is forced whatever the engine setting says, because a V3 session opens under no other engine.
 */
export function createKiroReplayLoader(
  host: ProviderRuntimeHost,
  nativeFactory: KiroExecutionNativeFactory = DEFAULT_NATIVE_FACTORY,
  resolveLaunch: (context: KiroACPLaunchContext) => Promise<KiroACPLaunch> = context => (
    resolveKiroACPLaunch(context, 'v3')
  ),
): KiroReplayHistoryLoader {
  return async (sessionId, vaultPath) => {
    const command = await host.resolveCliPath() ?? 'kiro-cli';
    const cwd = vaultPath ?? host.workingDirectory ?? process.cwd();
    const env = buildKiroRuntimeEnv(host.environmentText, command);
    const { args } = await resolveLaunch({ command, cwd, env });
    const native = nativeFactory.create({
      args,
      command,
      cwd,
      env,
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: host.clientVersion ?? '0.0.0',
    });
    try {
      resolveKiroInitializedEngine('v3', await native.initialize() ?? undefined);
      const { history } = await loadKiroSessionReplay(native, { cwd, mcpServers: [], sessionId });
      return history;
    } finally {
      await native.shutdown().catch(() => {});
    }
  };
}
