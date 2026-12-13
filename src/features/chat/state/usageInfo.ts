import { toProviderRuntimeModelId } from '@/core/providers/modelSelection';
import type { ProviderId } from '@/core/providers/types';
import type { UsageCost, UsageInfo } from '@/core/types';

export interface ContextUsageDisplayContext {
  providerId: ProviderId | null;
  model: string | null | undefined;
  customContextLimits?: Record<string, number>;
}

export function isValidContextWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

export function calculateUsagePercentage(contextTokens: number, contextWindow: number): number {
  return contextWindow > 0
    ? Math.min(100, Math.max(0, Math.round((contextTokens / contextWindow) * 100)))
    : 0;
}

function withContextWindow(usage: UsageInfo, contextWindow: number): UsageInfo {
  return {
    ...usage,
    contextWindow,
    // A percentage-only report (no token count, e.g. kiro-cli) keeps its own percentage.
    percentage: usage.contextTokens > 0
      ? calculateUsagePercentage(usage.contextTokens, contextWindow)
      : usage.percentage,
  };
}

function toRuntimeModelId(providerId: ProviderId | null, model: string): string {
  const trimmed = model.trim();
  return providerId ? toProviderRuntimeModelId(providerId, trimmed) : trimmed;
}

function resolveCustomContextLimit(
  context: ContextUsageDisplayContext,
): number | null {
  const { providerId, model, customContextLimits: customLimits } = context;
  if (!model || !customLimits) return null;

  const exact = customLimits[model];
  if (isValidContextWindow(exact)) return exact;

  const runtimeModel = toRuntimeModelId(providerId, model);
  const runtimeExact = customLimits[runtimeModel];
  if (isValidContextWindow(runtimeExact)) return runtimeExact;

  const normalize = (id: string): string => toRuntimeModelId(providerId, id).toLowerCase();
  const normalizedModel = normalize(runtimeModel);
  const matches = Object.entries(customLimits)
    .filter(([key, limit]) =>
      normalize(key) === normalizedModel
      && isValidContextWindow(limit)
    )
    .map(([, limit]) => limit);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Projects raw provider usage into the context meter's display value. A valid
 * provider-reported window wins; the reporting model's custom limit
 * is only a fallback. Returns null when the meter should stay hidden.
 */
export function projectContextUsageDisplay(
  usage: UsageInfo | null,
  context: ContextUsageDisplayContext,
): UsageInfo | null {
  if (!usage) return null;
  if (usage.contextTokens <= 0) return usage.percentage > 0 ? usage : null;

  const reportedWindow = isValidContextWindow(usage.contextWindow)
    ? usage.contextWindow
    : null;
  const contextWindow = reportedWindow
    ?? resolveCustomContextLimit({ ...context, model: usage.model ?? context.model });
  return contextWindow === null ? null : withContextWindow(usage, contextWindow);
}

/**
 * Applies a raw usage update. A partial update without a valid window keeps the
 * last reported window of the same model. For a different model, keep the whole
 * previous report until a complete report arrives, so counts and windows agree.
 */
export function mergeReportedUsage(previous: UsageInfo | null, next: UsageInfo): UsageInfo {
  // A cost-only report (no context data) must not reset the context meter.
  const merged = next.cost && previous && isContextEmpty(next)
    ? previous
    : mergeContext(previous, next);
  const cost = next.cost ?? previous?.cost;
  const totalCost = accumulateCost(previous, next);
  if (!cost) return merged;
  return { ...merged, cost, totalCost };
}

function isContextEmpty(usage: UsageInfo): boolean {
  return usage.contextTokens <= 0 && usage.percentage <= 0 && !isValidContextWindow(usage.contextWindow);
}

/** Adds the turn's cost to the running total; a currency change restarts it from the latest turn. */
function accumulateCost(previous: UsageInfo | null, next: UsageInfo): UsageCost | undefined {
  if (!next.cost) return previous?.totalCost;
  const total = previous?.totalCost;
  return total && total.currency === next.cost.currency
    ? { amount: total.amount + next.cost.amount, currency: total.currency }
    : next.cost;
}

function mergeContext(previous: UsageInfo | null, next: UsageInfo): UsageInfo {
  if (isValidContextWindow(next.contextWindow)) return next;

  if (previous && previous.model !== next.model && isValidContextWindow(previous.contextWindow)) {
    return previous;
  }

  const retainedWindow = previous
    && previous.model === next.model
    && isValidContextWindow(previous.contextWindow)
    ? previous.contextWindow
    : 0;
  return withContextWindow(next, retainedWindow);
}
