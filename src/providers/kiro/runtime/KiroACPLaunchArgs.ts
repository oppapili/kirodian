import { parseCLIVersion } from '@/core/providers/cli/CLIInstallationProbe';

import type { KiroEngine } from '../types';
import {
  type KiroCatalogCommandRunner,
  SpawnKiroCatalogCommandRunner,
} from './KiroModelCatalogService';

// `--agent-engine` and the `acp.agentEngine` setting arrived in kiro-cli 2.36
// (https://kiro.dev/docs/cli/acp/). Older CLIs reject unknown flags and fail to start.
const AGENT_ENGINE_FLAG_MIN_VERSION: readonly [number, number, number] = [2, 36, 0];
const VERSION_COMMAND_TIMEOUT_MS = 5_000;

export interface KiroACPLaunchContext {
  readonly command: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export interface KiroACPLaunch {
  readonly args: string[];
  /** False when `engine` was requested but the CLI predates `--agent-engine`, so it cannot be honored. */
  readonly engineFlagSupported: boolean;
}

/**
 * Builds `kiro-cli acp` arguments that select `engine` whenever the CLI accepts
 * `--agent-engine`. Always passing the flag keeps a user-level `acp.agentEngine` in the kiro-cli
 * settings from overriding Kirodian's own setting. V3 rejects `--agent`, `--model`, `--effort`
 * and the trust flags, so none is ever added. An unknown version is treated as new enough: a
 * missing or unparsable `--version` is far more likely on a current CLI than on one older than 2.36.
 */
export function buildKiroACPArgs(versionOutput: string | null, engine: KiroEngine): string[] {
  return supportsAgentEngineFlag(versionOutput) ? ['acp', '--agent-engine', engine] : ['acp'];
}

/** Reads `kiro-cli --version` and builds the `acp` launch for `engine`. */
export async function resolveKiroACPLaunch(
  context: KiroACPLaunchContext,
  engine: KiroEngine,
  signal?: AbortSignal,
  runner: KiroCatalogCommandRunner = new SpawnKiroCatalogCommandRunner(),
): Promise<KiroACPLaunch> {
  const versionOutput = await readVersionOutput(context, signal, runner);
  return {
    args: buildKiroACPArgs(versionOutput, engine),
    engineFlagSupported: supportsAgentEngineFlag(versionOutput),
  };
}

async function readVersionOutput(
  context: KiroACPLaunchContext,
  signal: AbortSignal | undefined,
  runner: KiroCatalogCommandRunner,
): Promise<string | null> {
  try {
    const result = await runner.run({
      args: ['--version'],
      command: context.command,
      cwd: context.cwd,
      env: context.env,
      signal,
      timeoutMs: VERSION_COMMAND_TIMEOUT_MS,
    });
    return result.exitCode === 0 && !result.termination ? result.stdout : null;
  } catch {
    return null;
  }
}

function supportsAgentEngineFlag(versionOutput: string | null): boolean {
  const version = parseCLIVersion(versionOutput);
  return !version || isAtLeast(version, AGENT_ENGINE_FLAG_MIN_VERSION);
}

function isAtLeast(version: string, minimum: readonly [number, number, number]): boolean {
  const parts = version.split(/[-+]/u)[0].split('.').map(Number);
  for (let index = 0; index < minimum.length; index += 1) {
    if (parts[index] !== minimum[index]) return parts[index] > minimum[index];
  }
  return true;
}
