import type {
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
  ACPSessionConfigOption,
} from '../../acp';
import { expandKiroPersistentOptions, type KiroConsentContext } from './KiroApprovalConsent';
import type { KiroExecutionNativeConnection } from './KiroExecutionBackend';

const AUTOPILOT_CONFIG_ID = 'autopilot';
const AUTOPILOT_OFF = 'off';

const CANCELLED_RESPONSE: ACPRequestPermissionResponse = {
  outcome: { outcome: 'cancelled' },
};

function findAutopilotOption(
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
): Extract<ACPSessionConfigOption, { type: 'select' }> | undefined {
  const option = configOptions?.find(entry => entry.id === AUTOPILOT_CONFIG_ID);
  return option?.type === 'select' ? option : undefined;
}

/**
 * Switches a V3-style session to supervised approval.
 *
 * kiro-cli V3 advertises an `autopilot` config option that defaults to `on`, which
 * suppresses `session/request_permission`. Safe mode and the read-only policy rely on
 * those requests, so the option is forced to `off` whenever the session advertises it.
 * Detection is by the advertised option, not by engine version, so V2 sessions (which
 * carry no `autopilot` option) send nothing. Failure throws so the turn never starts
 * unguarded.
 */
export async function ensureKiroSupervisedApproval(
  native: Pick<KiroExecutionNativeConnection, 'setConfigOption'>,
  sessionId: string,
  configOptions: readonly ACPSessionConfigOption[] | null | undefined,
): Promise<void> {
  const autopilot = findAutopilotOption(configOptions);
  if (!autopilot || autopilot.currentValue === AUTOPILOT_OFF) return;

  let response;
  try {
    response = await native.setConfigOption({
      configId: AUTOPILOT_CONFIG_ID,
      sessionId,
      value: AUTOPILOT_OFF,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Kiro approval prompts could not be enabled (session/set_config_option autopilot=off failed: ${reason}). `
      + 'The turn was not started because tools could run without confirmation.',
      { cause: error },
    );
  }

  const applied = findAutopilotOption(response?.configOptions);
  if (applied && applied.currentValue !== AUTOPILOT_OFF) {
    throw new Error(
      `Kiro approval prompts could not be enabled (autopilot stayed "${applied.currentValue}"). `
      + 'The turn was not started because tools could run without confirmation.',
    );
  }
}

/** V3 end-of-turn review of the files a turn changed (`_meta.kiro.type`). */
function isKiroTurnReview(request: ACPRequestPermissionRequest): boolean {
  const kiro = (request._meta as { kiro?: { type?: unknown } } | null | undefined)?.kiro;
  return kiro?.type === 'turn_approval';
}

export type KiroPermissionResolution =
  | { kind: 'respond'; response: ACPRequestPermissionResponse }
  | { kind: 'ask'; request: ACPRequestPermissionRequest; consent?: KiroConsentContext };

/**
 * Decides how a `session/request_permission` is answered.
 *
 * - `passive` / `read-only` tool policies cancel every request.
 * - Auto-approve (YOLO or `unrestricted`) selects the `allow_once` option by kind. It never
 *   falls back to a persistent or reject option; with no `allow_once` it asks the user.
 * - `autoApproveTurnReview` (Accept file changes) approves only the V3 end-of-turn "Review changes"
 *   request the same way. Per-tool requests stay with the user; the file-write ones are removed
 *   by the `edit-workspace` preset at `session/new`, not here.
 * - Otherwise the request goes to the approval UI. V3 requests (identified by `_meta.kiro`)
 *   get one persistent option per scope kiro-cli offers, or none when the request carries no
 *   usable `_meta.kiro.consent` (the reply must echo it, see `KiroApprovalConsent.ts`). V2
 *   requests are left unchanged.
 */
export function resolveKiroPermission(
  request: ACPRequestPermissionRequest,
  toolPolicyKind: string | undefined,
  autoApprove: boolean,
  autoApproveTurnReview = false,
): KiroPermissionResolution {
  if (toolPolicyKind === 'passive' || toolPolicyKind === 'read-only') {
    return { kind: 'respond', response: CANCELLED_RESPONSE };
  }
  if (autoApprove || (autoApproveTurnReview && isKiroTurnReview(request))) {
    const allowOnce = request.options.find(option => option.kind === 'allow_once');
    if (allowOnce) {
      return {
        kind: 'respond',
        response: { outcome: { optionId: allowOnce.optionId, outcome: 'selected' } },
      };
    }
  }
  if (!request._meta || !('kiro' in request._meta)) return { kind: 'ask', request };
  const { consent, request: expanded } = expandKiroPersistentOptions(request);
  return consent ? { consent, kind: 'ask', request: expanded } : { kind: 'ask', request: expanded };
}
