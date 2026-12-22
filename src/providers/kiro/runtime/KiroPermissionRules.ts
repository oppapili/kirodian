// `_kiro/permissions/list` answers `{ rules: [{ capability, match[], exclude?, effect, scope,
// source }] }` for one session (observed on kiro-cli 3.13.0). kiro-cli does not list it in
// `extensionMethods`, so it is unpublished and may change or vanish. Kirodian only reads it.

export const KIRO_PERMISSIONS_LIST_METHOD = '_kiro/permissions/list';

/** One permission rule a session loaded. `scope` and `effect` stay strings: new values pass through. */
export interface KiroPermissionRule {
  capability: string;
  effect: string;
  exclude: string[];
  match: string[];
  /** Observed: `kiro` (built in), `user`, `agent`. Documented but not observed: `workspace`, `administration`. */
  scope: string;
  /** A file path for `user` rules; an internal label such as `kiro-scope` for built-in ones. */
  source: string;
}

/**
 * Reads the answer of `_kiro/permissions/list`. Returns null when the answer is not
 * `{ rules: [...] }` or when no entry is readable; an empty `rules` array is a valid empty list.
 */
export function parseKiroPermissionRules(result: unknown): KiroPermissionRule[] | null {
  const entries = isRecord(result) ? result.rules : undefined;
  if (!Array.isArray(entries)) return null;
  const rules: KiroPermissionRule[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.capability !== 'string' || typeof entry.effect !== 'string') continue;
    rules.push({
      capability: entry.capability,
      effect: entry.effect,
      exclude: strings(entry.exclude),
      match: strings(entry.match),
      scope: typeof entry.scope === 'string' ? entry.scope : '',
      source: typeof entry.source === 'string' ? entry.source : '',
    });
  }
  return entries.length > 0 && rules.length === 0 ? null : rules;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
