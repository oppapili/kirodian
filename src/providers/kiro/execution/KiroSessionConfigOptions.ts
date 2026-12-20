import type { ACPSessionConfigOption } from '../../acp';
import type { KiroExecutionNativeConnection } from './KiroExecutionBackend';

type SelectConfigOption = Extract<ACPSessionConfigOption, { type: 'select' }>;
type ConfigOptions = readonly ACPSessionConfigOption[] | null | undefined;

const MODEL_CONFIG_ID = 'model';
const EFFORT_CONFIG_ID = 'effortLevel';

/**
 * V2 mode ids Kirodian maps its permission/selector state onto, and the V3 mode id that
 * replaces each. V3 ignores unknown ids silently (it falls back to `vibe` with only a
 * `_kiro/customAgent/not_found` notification), so every V3 send goes through this table.
 */
const KIRO_V3_MODE_ID_BY_V2: Readonly<Record<string, string>> = Object.freeze({
  kiro_default: 'vibe',
  kiro_planner: 'plan',
});

function findSelectOption(options: ConfigOptions, id: string): SelectConfigOption | undefined {
  const option = options?.find(entry => entry.id === id);
  return option?.type === 'select' ? option : undefined;
}

function listValues(option: SelectConfigOption): string[] {
  return option.options.flatMap(entry => ('options' in entry ? entry.options : [entry]))
    .map(entry => entry.value);
}

/**
 * True when the session response advertises a `model` config option, which is how a V3
 * session is recognized. V2 reports models through `models` and never carries one.
 */
export function hasKiroModelConfigOption(options: ConfigOptions): boolean {
  return findSelectOption(options, MODEL_CONFIG_ID) !== undefined;
}

/**
 * The value to send with `session/set_config_option` `model`, or null when the option does
 * not list the model or it is already current.
 */
export function pickKiroModelConfigValue(options: ConfigOptions, rawModel: string): string | null {
  const option = findSelectOption(options, MODEL_CONFIG_ID);
  if (!option || option.currentValue === rawModel || !listValues(option).includes(rawModel)) {
    return null;
  }
  return rawModel;
}

/**
 * The first candidate that the session's `effortLevel` option lists and that is not already
 * current. The option only exists for models that support effort, so a missing option or an
 * unlisted candidate sends nothing.
 */
export function pickKiroEffortConfigValue(
  options: ConfigOptions,
  candidates: readonly string[],
): string | null {
  const option = findSelectOption(options, EFFORT_CONFIG_ID);
  if (!option) return null;
  const listed = listValues(option);
  const value = candidates.find(candidate => listed.includes(candidate));
  return value && value !== option.currentValue ? value : null;
}

/**
 * Maps a requested mode id onto a V3 mode id the live session lists. Returns a reason
 * instead of an id when the session does not list it, so the caller can tell the user why
 * nothing was sent.
 */
export function resolveKiroV3ModeId(
  requested: string,
  availableModeIds: ReadonlySet<string>,
): { modeId: string } | { reason: string } {
  const modeId = KIRO_V3_MODE_ID_BY_V2[requested] ?? requested;
  if (availableModeIds.has(modeId)) return { modeId };
  const mapped = modeId === requested ? '' : ` (mapped to "${modeId}")`;
  return {
    reason: `Kiro mode "${requested}"${mapped} is not available in this session, so it was not sent.`,
  };
}

/**
 * The V3 mode id to pass as `_meta.kiro.modeId` on `session/new`, or null to pass nothing.
 * V3 turns an unknown id into `vibe` without an error, so only an id in `knownModeIds` (modes
 * a previous Kiro session reported) is sent; otherwise the post-create `applyKiroV3Mode`
 * path still applies the mode.
 */
export function pickKiroV3InitialModeId(
  requested: string | null,
  knownModeIds: ReadonlySet<string>,
): string | null {
  if (!requested) return null;
  const resolved = resolveKiroV3ModeId(requested, knownModeIds);
  return 'modeId' in resolved ? resolved.modeId : null;
}

/** What a V3 session last reported, kept so each turn only sends what changed. */
export interface KiroV3SessionState {
  configOptions: readonly ACPSessionConfigOption[];
  currentModeId: string | null;
  modeIds: ReadonlySet<string>;
}

/** The configuration a turn wants, already resolved from settings. */
export interface KiroV3DesiredConfiguration {
  /** Effort values in priority order; the first one the session lists is sent. */
  effortCandidates: readonly string[];
  /** Requested mode id (V2 or V3 spelling), or null to leave the mode alone. */
  mode: string | null;
  /** Raw model id, or null to leave the model alone. */
  model: string | null;
}

type V3Native = Pick<KiroExecutionNativeConnection, 'setConfigOption' | 'setMode'>;

/**
 * Applies model, effort and mode to a V3 session. V3 rejects `session/set_model` and needs
 * `session/set_config_option`; the effort option only appears after a model that supports it
 * is selected, so it is read from the model response. Only values that differ from the
 * session's current ones are sent. A session that lists no `model` option gets no model request
 * (never `session/set_model`) and a notice. Returns user-visible notices for anything not sent.
 */
export async function applyKiroV3Configuration(
  native: V3Native,
  sessionId: string,
  state: KiroV3SessionState,
  desired: KiroV3DesiredConfiguration,
): Promise<string[]> {
  const notices: string[] = [];
  if (desired.model && !hasKiroModelConfigOption(state.configOptions)) {
    notices.push(
      'Kiro did not offer a model setting for this session, so the selected model was not sent. '
      + 'kiro-cli uses its own default model.',
    );
  }
  const model = desired.model
    ? pickKiroModelConfigValue(state.configOptions, desired.model)
    : null;
  if (model) {
    const response = await native.setConfigOption({ configId: MODEL_CONFIG_ID, sessionId, value: model });
    state.configOptions = response.configOptions ?? state.configOptions;
  }
  const effort = pickKiroEffortConfigValue(state.configOptions, desired.effortCandidates);
  if (effort) {
    const response = await native.setConfigOption({ configId: EFFORT_CONFIG_ID, sessionId, value: effort });
    state.configOptions = response.configOptions ?? state.configOptions;
  }
  if (desired.mode) {
    const notice = await applyKiroV3Mode(native, sessionId, state, desired.mode);
    if (notice) notices.push(notice);
  }
  return notices;
}

/** Sends one mode to a V3 session; returns a notice when it was not sent because the session lacks it. */
export async function applyKiroV3Mode(
  native: Pick<KiroExecutionNativeConnection, 'setMode'>,
  sessionId: string,
  state: KiroV3SessionState,
  requested: string,
): Promise<string | null> {
  const resolved = resolveKiroV3ModeId(requested, state.modeIds);
  if ('reason' in resolved) return resolved.reason;
  if (resolved.modeId === state.currentModeId) return null;
  await native.setMode({ modeId: resolved.modeId, sessionId });
  state.currentModeId = resolved.modeId;
  return null;
}
