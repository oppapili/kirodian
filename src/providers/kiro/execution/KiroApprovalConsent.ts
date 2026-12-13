import { t } from '@/i18n/i18n';

import type {
  ACPPermissionOption,
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
} from '../../acp';

/** Persistence scopes kiro-cli V3 accepts in `_meta.kiro.consent.scope`, narrowest first. */
const CONSENT_SCOPES = ['session', 'workspace', 'user'] as const;

const PERSISTENT_LABEL_KEYS = {
  allow: {
    session: 'chat.approval.persistAllowSession',
    user: 'chat.approval.persistAllowUser',
    workspace: 'chat.approval.persistAllowWorkspace',
  },
  deny: {
    session: 'chat.approval.persistDenySession',
    user: 'chat.approval.persistDenyUser',
    workspace: 'chat.approval.persistDenyWorkspace',
  },
} as const;

export type KiroConsentScope = (typeof CONSENT_SCOPES)[number];

/** What a persistent option variant stands for, so its reply can carry the right consent. */
export interface KiroConsentContext {
  readonly resource: string;
  readonly variants: ReadonlyMap<string, { optionId: string; scope: KiroConsentScope }>;
  readonly workspaceRoot: string;
}

export interface KiroExpandedPermission {
  readonly consent?: KiroConsentContext;
  readonly request: ACPRequestPermissionRequest;
}

/**
 * Replaces each persistent option of a V3 request with one variant per scope kiro-cli offers.
 *
 * Only options the agent supplied are expanded, and the resource is the exact one the agent
 * named (no wildcard), so the narrowest rule is the only one a user can pick. The request keeps
 * only its one-time options when the agent does not mark the consent as persistable, names no
 * scopes, or omits the resource or workspace root that the reply must echo.
 */
export function expandKiroPersistentOptions(
  request: ACPRequestPermissionRequest,
): KiroExpandedPermission {
  const consent = readConsent(request);
  const variants = new Map<string, { optionId: string; scope: KiroConsentScope }>();
  const options: ACPPermissionOption[] = [];

  for (const option of request.options) {
    const persistent = option.kind === 'allow_always' || option.kind === 'reject_always';
    if (!persistent) {
      options.push(option);
      continue;
    }
    for (const scope of consent?.scopes ?? []) {
      const optionId = `${option.optionId}:${scope}`;
      variants.set(optionId, { optionId: option.optionId, scope });
      options.push({
        kind: option.kind,
        name: persistentLabel(option.kind, scope, consent!.resource),
        optionId,
      });
    }
  }

  const expanded = { ...request, options };
  return consent && variants.size > 0
    ? { consent: { resource: consent.resource, variants, workspaceRoot: consent.workspaceRoot }, request: expanded }
    : { request: expanded };
}

/**
 * Turns a selected persistent variant back into the agent's own option id plus the canonical
 * `_meta.kiro.consent`. Any other response is returned unchanged.
 */
export function applyKiroConsent(
  response: ACPRequestPermissionResponse,
  consent: KiroConsentContext | undefined,
): ACPRequestPermissionResponse {
  if (!consent || response.outcome.outcome !== 'selected') return response;
  const variant = consent.variants.get(response.outcome.optionId);
  if (!variant) return response;
  return {
    _meta: {
      kiro: {
        consent: {
          resource: consent.resource,
          scope: variant.scope,
          workspaceRoot: consent.workspaceRoot,
        },
      },
    },
    outcome: { optionId: variant.optionId, outcome: 'selected' },
  };
}

function persistentLabel(
  kind: ACPPermissionOption['kind'],
  scope: KiroConsentScope,
  resource: string,
): string {
  return t(PERSISTENT_LABEL_KEYS[kind === 'allow_always' ? 'allow' : 'deny'][scope], { resource });
}

function readConsent(request: ACPRequestPermissionRequest): {
  resource: string;
  scopes: KiroConsentScope[];
  workspaceRoot: string;
} | undefined {
  const kiro = asRecord(request._meta?.kiro);
  const consent = asRecord(kiro?.consent);
  if (!consent || consent.persistableConsent === false) return undefined;
  const { resource, workspaceRoot } = consent;
  if (typeof resource !== 'string' || !resource || typeof workspaceRoot !== 'string' || !workspaceRoot) {
    return undefined;
  }
  // shortcut: an absent `scopes` list offers no persistent choice; 3.10.2 always sends it.
  const offered = Array.isArray(consent.scopes) ? consent.scopes : [];
  const scopes = CONSENT_SCOPES.filter(scope => offered.includes(scope));
  return scopes.length > 0 ? { resource, scopes: [...scopes], workspaceRoot } : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
