import { t } from '../../../i18n/i18n';
import type { ACPInitializeResponse } from '../../acp';
import type { KiroEngine } from '../types';

/**
 * Reads the engine a `kiro-cli acp` launch selects from its arguments. Without
 * `--agent-engine` the CLI runs V2, the only engine older CLIs have.
 */
export function resolveKiroLaunchEngine(args: readonly string[]): KiroEngine {
  const flagIndex = args.indexOf('--agent-engine');
  return flagIndex >= 0 && args[flagIndex + 1] === 'v3' ? 'v3' : 'v2';
}

/**
 * Refuses to open a session with an engine that cannot read it. V2 cannot open a
 * V3 session (kiro.dev V3 ACP migration guide), so the caller must stop before
 * `session/load` instead of falling back to `session/new`. A session with no
 * stored engine predates the field and counts as V2.
 */
export function assertKiroSessionOpenable(
  sessionEngine: KiroEngine | undefined,
  launchEngine: KiroEngine,
  sessionId: string,
): void {
  if ((sessionEngine ?? 'v2') === 'v3' && launchEngine === 'v2') {
    throw new Error(
      `Kiro session ${sessionId} was created by the V3 engine and cannot be opened by the V2 engine this client launches.`,
    );
  }
}

/**
 * Reads the engine that answered `initialize`: only V3 advertises `agentCapabilities._meta.kiro`
 * (`protocolVersion` and `agentInfo.version` do not tell the engines apart). Throws when it is
 * not the engine the launch selected, so a user-level kiro-cli setting or an old CLI cannot
 * silently run the wrong engine. A connection that returns no response is trusted, and so is a
 * start that still lists `authMethods`: a not-logged-in CLI answers V2 and V3 alike without the
 * marker, so the engine cannot be told and the later "Authentication required" error is the
 * message to show.
 */
export function resolveKiroInitializedEngine(
  selected: KiroEngine,
  response: ACPInitializeResponse | undefined,
): KiroEngine {
  if (!response) return selected;
  if (!response.agentCapabilities?._meta?.kiro && response.authMethods?.length) return selected;
  const actual: KiroEngine = response.agentCapabilities?._meta?.kiro ? 'v3' : 'v2';
  if (actual !== selected) {
    throw new Error(t('settings.kiro.acpEngine.mismatch', {
      actual: actual.toUpperCase(),
      selected: selected.toUpperCase(),
    }));
  }
  return actual;
}

/**
 * True when `initialize` advertised `sessionCapabilities.fork` with `_meta.kiro.messageId`, so
 * `session/fork` may be sent with a message id. Only an advertised extension is used.
 */
export function advertisesKiroForkByMessageId(response: ACPInitializeResponse | undefined): boolean {
  const meta = response?.agentCapabilities?.sessionCapabilities?.fork?._meta as
    { kiro?: { messageId?: unknown } } | null | undefined;
  return meta?.kiro?.messageId === true;
}

/**
 * True when `initialize` advertised both `sessionCapabilities.list` and `.delete` (V3), so the
 * native sessions may be listed and deleted. Only advertised methods are sent.
 */
export function advertisesKiroSessionListAndDelete(response: ACPInitializeResponse | undefined): boolean {
  const capabilities = response?.agentCapabilities?.sessionCapabilities;
  return capabilities?.list != null && capabilities?.delete != null;
}

/** The `data.details` text kiro-cli V3 returns when a session has no turn to fork from (3.10.2). */
export const KIRO_FORK_EMPTY_SESSION_DETAIL = 'No effective messages to fork from';
