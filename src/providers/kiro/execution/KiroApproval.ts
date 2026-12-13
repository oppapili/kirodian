import type {
  ACPPermissionOption,
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
  ACPSessionConfigOption,
} from '../../acp';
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

export type KiroPermissionResolution =
  | { kind: 'respond'; response: ACPRequestPermissionResponse }
  | { kind: 'ask'; request: ACPRequestPermissionRequest };

/**
 * Decides how a `session/request_permission` is answered.
 *
 * - `passive` / `read-only` tool policies cancel every request.
 * - Auto-approve (YOLO or `unrestricted`) selects the `allow_once` option by kind. It never
 *   falls back to a persistent or reject option; with no `allow_once` it asks the user.
 * - Otherwise the request goes to the approval UI. V3 requests (identified by `_meta.kiro`)
 *   lose their persistent options, because kiro-cli expects `_meta.kiro.consent` on those
 *   replies and the behavior without it is unverified. V2 requests are left unchanged.
 */
export function resolveKiroPermission(
  request: ACPRequestPermissionRequest,
  toolPolicyKind: string | undefined,
  autoApprove: boolean,
): KiroPermissionResolution {
  if (toolPolicyKind === 'passive' || toolPolicyKind === 'read-only') {
    return { kind: 'respond', response: CANCELLED_RESPONSE };
  }
  if (autoApprove) {
    const allowOnce = request.options.find(option => option.kind === 'allow_once');
    if (allowOnce) {
      return {
        kind: 'respond',
        response: { outcome: { optionId: allowOnce.optionId, outcome: 'selected' } },
      };
    }
  }
  return { kind: 'ask', request: hidePersistentOptionsForV3(request) };
}

function hidePersistentOptionsForV3(
  request: ACPRequestPermissionRequest,
): ACPRequestPermissionRequest {
  if (!request._meta || !('kiro' in request._meta)) return request;
  const options = request.options.filter(
    (option: ACPPermissionOption) => option.kind === 'allow_once' || option.kind === 'reject_once',
  );
  return { ...request, options };
}
