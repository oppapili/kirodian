import { escapePromptXMLAttribute } from './promptXML';

/** Default number of paths listed per direction. */
export const BACKLINK_CONTEXT_DEFAULT_LIMIT = 20;
export const BACKLINK_CONTEXT_MIN_LIMIT = 1;
export const BACKLINK_CONTEXT_MAX_LIMIT = 100;

/** Obsidian's `metadataCache.resolvedLinks`: source path -> (target path -> link count). */
export type ResolvedLinks = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Link paths of one Note. The counts are totals; the lists hold at most the limit. */
export interface BacklinkContext {
  readonly path: string;
  readonly backlinks: readonly string[];
  readonly backlinkCount: number;
  readonly outgoingLinks: readonly string[];
  readonly outgoingCount: number;
}

/** Returns a whole number in the allowed range; anything else (stored by hand, older data) becomes the default. */
export function normalizeBacklinkContextLimit(value: unknown): number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= BACKLINK_CONTEXT_MIN_LIMIT
    && value <= BACKLINK_CONTEXT_MAX_LIMIT
    ? value
    : BACKLINK_CONTEXT_DEFAULT_LIMIT;
}

/**
 * Collects the paths that link to a Note and the paths it links to, from resolved links only.
 *
 * One pass over `resolvedLinks` per call, with no index kept between calls: O(N) hash lookups for N notes that
 * have links, plus a sort of the matches. Self links are skipped. Returns null for anything that is not a `.md`
 * Note, and when the Note has no links either way. A path for which `isExcluded` is true is left out of the lists
 * and the counts.
 */
export function collectBacklinkContext(
  resolvedLinks: ResolvedLinks,
  path: string,
  limit: number,
  isExcluded: (path: string) => boolean = () => false,
): BacklinkContext | null {
  if (!path.toLowerCase().endsWith('.md')) return null;
  const max = normalizeBacklinkContextLimit(limit);
  const backlinks: string[] = [];
  for (const source of Object.keys(resolvedLinks)) {
    if (source !== path && Object.prototype.hasOwnProperty.call(resolvedLinks[source], path) && !isExcluded(source)) {
      backlinks.push(source);
    }
  }
  const outgoingLinks = Object.keys(resolvedLinks[path] ?? {}).filter(target => target !== path && !isExcluded(target));
  if (backlinks.length === 0 && outgoingLinks.length === 0) return null;
  const byPath = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return {
    path,
    backlinks: backlinks.sort(byPath).slice(0, max),
    backlinkCount: backlinks.length,
    outgoingLinks: outgoingLinks.sort(byPath).slice(0, max),
    outgoingCount: outgoingLinks.length,
  };
}

function formatLinks(tag: string, count: number, paths: readonly string[]): string {
  const entries = paths.map(path => `<link path="${escapePromptXMLAttribute(path)}" />`);
  return [`<${tag} count="${count}">`, ...entries, `</${tag}>`].join('\n');
}

/** Formats the context as `<backlink_context>`. Only paths are written, never note text. */
export function formatBacklinkContext(context: BacklinkContext): string {
  return [
    `<backlink_context path="${escapePromptXMLAttribute(context.path)}">`,
    formatLinks('backlinks', context.backlinkCount, context.backlinks),
    formatLinks('outgoing_links', context.outgoingCount, context.outgoingLinks),
    '</backlink_context>',
  ].join('\n');
}
