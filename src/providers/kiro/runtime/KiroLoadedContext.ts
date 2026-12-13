import * as os from 'node:os';

// kiro-cli V3 pushes what a session loaded as `_kiro/*` notifications, each one a
// full snapshot of its kind (observed on kiro-cli 3.10.2): `_kiro/mcp/status`
// repeats every server on every frame while servers move from `connecting` to
// `connected` or `failed`; `_kiro/steering/documents_changed` and
// `_kiro/progressive_context/items_changed` (skills) list every entry. V2 sends
// none of these, so the store stays empty there.
// Tool schemas, descriptions and file URIs are dropped on parse: the screen
// needs names and states only, and `_kiro/mcp/status` frames can be tens of KB.

export const KIRO_MCP_STATUS_METHOD = '_kiro/mcp/status';
export const KIRO_STEERING_DOCUMENTS_METHOD = '_kiro/steering/documents_changed';
export const KIRO_SKILL_ITEMS_METHOD = '_kiro/progressive_context/items_changed';

const MAX_ERROR_LENGTH = 200;
const MAX_REMEMBERED_SESSIONS = 10;

export interface KiroLoadedMcpServer {
  readonly name: string;
  /** Wire status: `connecting`, `connected`, `failed`; any other value is shown as is. */
  readonly status: string;
  readonly errorMessage?: string;
  readonly toolNames: readonly string[];
}

export interface KiroLoadedItem {
  readonly name: string;
  /** `global` or `workspace`, when the CLI says so. */
  readonly scope?: string;
}

export interface KiroLoadedContext {
  readonly sessionId: string;
  readonly mcpServers: readonly KiroLoadedMcpServer[];
  readonly steering: readonly KiroLoadedItem[];
  readonly skills: readonly KiroLoadedItem[];
}

export type KiroLoadedContextEvent =
  | { readonly kind: 'mcp'; readonly sessionId: string; readonly servers: readonly KiroLoadedMcpServer[] }
  | { readonly kind: 'steering'; readonly sessionId: string; readonly items: readonly KiroLoadedItem[] }
  | { readonly kind: 'skills'; readonly sessionId: string; readonly items: readonly KiroLoadedItem[] };

/** Parses `_kiro/mcp/status`; returns null for a malformed frame so the previous snapshot stays. */
export function parseKiroMcpStatus(params: unknown): KiroLoadedContextEvent | null {
  if (!isRecord(params) || typeof params.sessionId !== 'string' || !Array.isArray(params.servers)) return null;
  const byName = new Map<string, KiroLoadedMcpServer>();
  for (const server of params.servers) {
    if (!isRecord(server) || typeof server.name !== 'string' || typeof server.status !== 'string') continue;
    byName.set(server.name, {
      errorMessage: typeof server.errorMessage === 'string' ? sanitizeKiroErrorMessage(server.errorMessage) : undefined,
      name: server.name,
      status: server.status,
      toolNames: Array.isArray(server.tools)
        ? server.tools.flatMap(tool => (isRecord(tool) && typeof tool.name === 'string' ? [tool.name] : []))
        : [],
    });
  }
  return { kind: 'mcp', servers: [...byName.values()], sessionId: params.sessionId };
}

/** Parses `_kiro/steering/documents_changed`; a frame whose `status` is not `success` is ignored. */
export function parseKiroSteeringDocuments(params: unknown): KiroLoadedContextEvent | null {
  const parsed = parseItems(params, 'documents');
  return parsed ? { items: parsed.items, kind: 'steering', sessionId: parsed.sessionId } : null;
}

/** Parses `_kiro/progressive_context/items_changed`; keeps only `type: "skill"` entries. */
export function parseKiroSkillItems(params: unknown): KiroLoadedContextEvent | null {
  const parsed = parseItems(params, 'items', 'skill');
  return parsed ? { items: parsed.items, kind: 'skills', sessionId: parsed.sessionId } : null;
}

/**
 * Removes what an MCP error text can carry: bearer tokens, URL credentials and
 * query strings, and the home directory. Truncates to a screen-sized length.
 */
export function sanitizeKiroErrorMessage(message: string): string {
  let text = message
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer <redacted>')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1')
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/gi, '$1');
  const home = os.homedir();
  if (home) text = text.split(home).join('~');
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

function parseItems(
  params: unknown,
  key: string,
  type?: string,
): { items: KiroLoadedItem[]; sessionId: string } | null {
  if (!isRecord(params) || typeof params.sessionId !== 'string' || !Array.isArray(params[key])) return null;
  if (params.status !== undefined && params.status !== 'success') return null;
  const byName = new Map<string, KiroLoadedItem>();
  for (const entry of params[key] as unknown[]) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    if (type && entry.type !== type) continue;
    byName.set(entry.name, {
      name: entry.name,
      scope: typeof entry.scope === 'string' ? entry.scope : undefined,
    });
  }
  return { items: [...byName.values()], sessionId: params.sessionId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Holds the latest loaded-context snapshot per session. Every event replaces its
 * kind wholesale, so a repeated `_kiro/mcp/status` never duplicates a server.
 */
export class KiroLoadedContextStore {
  private readonly sessions = new Map<string, KiroLoadedContext>();
  private readonly failedReported = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();

  /**
   * Applies one event and returns the names of servers that failed in this
   * event for the first time in their session (for a one-time warning).
   */
  apply(event: KiroLoadedContextEvent): string[] {
    const previous = this.sessions.get(event.sessionId) ?? {
      mcpServers: [], sessionId: event.sessionId, skills: [], steering: [],
    };
    const next: KiroLoadedContext = event.kind === 'mcp'
      ? { ...previous, mcpServers: event.servers }
      : event.kind === 'steering'
        ? { ...previous, steering: event.items }
        : { ...previous, skills: event.items };
    // Re-insert so the Map order tracks recency; `latest()` reads the last entry.
    this.sessions.delete(event.sessionId);
    this.sessions.set(event.sessionId, next);
    for (const oldest of [...this.sessions.keys()].slice(0, -MAX_REMEMBERED_SESSIONS)) {
      this.sessions.delete(oldest);
      this.failedReported.delete(oldest);
    }
    const newlyFailed = event.kind === 'mcp' ? this.takeNewlyFailed(event) : [];
    for (const listener of [...this.listeners]) listener();
    return newlyFailed;
  }

  /** The session that received the most recent event, or null before any. */
  latest(): KiroLoadedContext | null {
    let latest: KiroLoadedContext | null = null;
    for (const context of this.sessions.values()) latest = context;
    return latest;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private takeNewlyFailed(event: Extract<KiroLoadedContextEvent, { kind: 'mcp' }>): string[] {
    const reported = this.failedReported.get(event.sessionId) ?? new Set<string>();
    this.failedReported.set(event.sessionId, reported);
    const fresh = event.servers
      .filter(server => server.status === 'failed' && !reported.has(server.name))
      .map(server => server.name);
    for (const name of fresh) reported.add(name);
    return fresh;
  }
}
