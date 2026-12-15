import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { ACPInitializeResponse } from '../../acp';
import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeFactory,
} from '../execution/KiroExecutionBackend';
import { KiroExecutionNativeConnectionImpl } from '../execution/KiroExecutionNativeConnection';
import {
  type KiroACPLaunch,
  type KiroACPLaunchContext,
  resolveKiroACPLaunch,
} from '../runtime/KiroACPLaunchArgs';
import { resolveKiroInitializedEngine } from '../runtime/KiroEngine';
import { buildKiroRuntimeEnv } from '../runtime/KiroRuntimeEnvironment';

export const DEFAULT_KIRO_NATIVE_FACTORY: KiroExecutionNativeFactory = {
  create: options => new KiroExecutionNativeConnectionImpl(options),
};

export type KiroLaunchResolver = (context: KiroACPLaunchContext) => Promise<KiroACPLaunch>;

const resolveV3Launch: KiroLaunchResolver = context => resolveKiroACPLaunch(context, 'v3');

/**
 * Runs `run` on a short-lived V3 `kiro-cli acp` process and shuts it down afterwards. The V3
 * engine is forced whatever the engine setting says, because the V3 session store opens under
 * no other engine. `run` receives the `initialize` response so it can check advertised methods.
 */
export async function withKiroV3Connection<T>(
  host: ProviderRuntimeHost,
  cwd: string,
  nativeFactory: KiroExecutionNativeFactory = DEFAULT_KIRO_NATIVE_FACTORY,
  resolveLaunch: KiroLaunchResolver = resolveV3Launch,
  run: (
    native: KiroExecutionNativeConnection,
    initialized: ACPInitializeResponse | undefined,
  ) => Promise<T>,
): Promise<T> {
  const command = await host.resolveCliPath() ?? 'kiro-cli';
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
    const initialized = await native.initialize() ?? undefined;
    resolveKiroInitializedEngine('v3', initialized);
    return await run(native, initialized);
  } finally {
    await native.shutdown().catch(() => {});
  }
}
