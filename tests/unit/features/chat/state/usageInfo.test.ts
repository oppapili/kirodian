import type { UsageInfo } from '@/core/types';
import {
  calculateUsagePercentage,
  mergeReportedUsage,
  projectContextUsageDisplay,
} from '@/features/chat/state/usageInfo';

function usage(overrides: Partial<UsageInfo> = {}): UsageInfo {
  return {
    model: 'model-a',
    inputTokens: 50_000,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    contextWindow: 0,
    contextTokens: 50_000,
    percentage: 0,
    ...overrides,
  };
}

describe('usageInfo', () => {
  describe('calculateUsagePercentage', () => {
    it('rounds to the nearest integer and clamps to 0-100', () => {
      expect(calculateUsagePercentage(13623, 100000)).toBe(14);
      expect(calculateUsagePercentage(500000, 200000)).toBe(100);
      expect(calculateUsagePercentage(500, 0)).toBe(0);
    });
  });

  describe('projectContextUsageDisplay', () => {
    const context = (customContextLimits: Record<string, number> = {}, model = 'model-a') => ({
      providerId: 'kiro' as const,
      model,
      customContextLimits,
    });

    it('uses a reported window even when a custom limit exists', () => {
      const display = projectContextUsageDisplay(
        usage({ contextWindow: 200_000 }),
        context({ 'model-a': 100_000 }),
      );

      expect(display).toMatchObject({ contextWindow: 200_000, contextTokens: 50_000, percentage: 25 });
    });

    it('falls back to the custom limit without a reported window', () => {
      expect(projectContextUsageDisplay(usage(), context({ 'model-a': 100_000 })))
        .toMatchObject({ contextWindow: 100_000, percentage: 50 });
    });

    it('hides the meter without a reported window or custom limit', () => {
      expect(projectContextUsageDisplay(usage(), context())).toBeNull();
    });

    it('shows a percentage-only report without a window', () => {
      const reported = usage({ contextTokens: 0, contextWindow: 0, percentage: 12 });

      expect(projectContextUsageDisplay(reported, context())).toBe(reported);
    });

    it('hides the meter without token usage', () => {
      expect(projectContextUsageDisplay(
        usage({ contextTokens: 0, contextWindow: 200_000 }),
        context({ 'model-a': 100_000 }),
      )).toBeNull();
      expect(projectContextUsageDisplay(null, context({ 'model-a': 100_000 }))).toBeNull();
    });

    it('matches custom limits by runtime model id for provider selection ids', () => {
      expect(projectContextUsageDisplay(
        usage({ model: 'model-a' }),
        { ...context({ 'model-a': 100_000 }, 'model-a'), providerId: 'kiro' as const },
      )).toMatchObject({ contextWindow: 100_000, percentage: 50 });
    });

    it('matches custom limits by an unambiguous case-insensitive runtime id', () => {
      const displayContext = {
        ...context({ 'model-a': 100_000 }, 'kiro:old-model-a'),
        providerId: 'kiro' as const,
        normalizeCustomContextLimitModel: (model: string) => model === 'old-model-a' ? 'model-a' : model,
      };

      expect(projectContextUsageDisplay(usage(), displayContext))
        .toMatchObject({ contextWindow: 100_000, percentage: 50 });
      expect(projectContextUsageDisplay(usage({ contextWindow: 200_000 }), displayContext))
        .toMatchObject({ contextWindow: 200_000, percentage: 25 });
    });



    it('ignores invalid custom limits and reported windows', () => {
      for (const invalid of [0, -1, NaN, Infinity]) {
        expect(projectContextUsageDisplay(
          usage({ contextWindow: invalid }),
          context({ 'model-a': invalid }),
        )).toBeNull();
      }
    });

    it('keeps the last report when selection changes', () => {
      expect(projectContextUsageDisplay(
        usage({ contextWindow: 200_000 }),
        context({ 'model-b': 100_000 }, 'model-b'),
      )).toMatchObject({ model: 'model-a', contextWindow: 200_000, percentage: 25 });
      expect(projectContextUsageDisplay(usage({ contextWindow: 200_000 }), context({}, 'model-b')))
        .toMatchObject({ model: 'model-a', contextWindow: 200_000, percentage: 25 });
    });

    it('uses the reported model for custom limits after selection changes', () => {
      expect(projectContextUsageDisplay(usage(), context({ 'model-a': 200_000, 'model-b': 100_000 }, 'model-b')))
        .toMatchObject({ model: 'model-a', contextWindow: 200_000, percentage: 25 });
    });

    it('keeps the raw usage unchanged', () => {
      const raw = usage();
      projectContextUsageDisplay(raw, context({ 'model-a': 100_000 }));
      expect(raw).toEqual(usage());
    });
  });

  describe('mergeReportedUsage', () => {
    it('keeps the reported percentage of a percentage-only update', () => {
      const merged = mergeReportedUsage(null, usage({ contextTokens: 0, contextWindow: 0, percentage: 12 }));

      expect(merged.percentage).toBe(12);
    });

    it('retains a valid same-model window when a partial update omits it', () => {
      const merged = mergeReportedUsage(
        usage({ contextWindow: 200_000, percentage: 25 }),
        usage({ contextTokens: 100_000 }),
      );

      expect(merged).toMatchObject({ contextWindow: 200_000, contextTokens: 100_000, percentage: 50 });
    });

    it('replaces the window with a new valid report', () => {
      expect(mergeReportedUsage(
        usage({ contextWindow: 200_000 }),
        usage({ contextWindow: 400_000, percentage: 13 }),
      )).toMatchObject({ contextWindow: 400_000, percentage: 13 });
    });

    it('retains the complete previous report until the new model reports a window', () => {
      const previous = usage({ contextWindow: 200_000, percentage: 25 });
      const partial = usage({ model: 'model-b', contextTokens: 100_000 });
      expect(mergeReportedUsage(previous, partial)).toBe(previous);
      const complete = { ...partial, contextWindow: 1_000_000, percentage: 10 };
      expect(mergeReportedUsage(previous, complete)).toBe(complete);
      expect(mergeReportedUsage(null, partial)).toMatchObject({ model: 'model-b', contextWindow: 0 });
    });

    it('normalizes invalid reported windows to zero', () => {
      expect(mergeReportedUsage(null, usage({ contextWindow: NaN, percentage: 50 })))
        .toMatchObject({ contextWindow: 0, percentage: 0 });
    });
  });

  describe('credit cost', () => {
    const costOnly = (amount: number, currency = 'credit'): UsageInfo => (
      { contextTokens: 0, contextWindow: 0, inputTokens: 0, percentage: 0, cost: { amount, currency } }
    );
    const context = (percentage: number): UsageInfo => (
      { contextTokens: 0, contextWindow: 0, inputTokens: 0, percentage }
    );

    it('should keep the context percentage when a cost-only report arrives', () => {
      expect(mergeReportedUsage(context(7), costOnly(0.1)).percentage).toBe(7);
    });

    it('should set the turn cost and the total on the first cost report', () => {
      expect(mergeReportedUsage(null, costOnly(0.1))).toMatchObject({ cost: { amount: 0.1 }, totalCost: { amount: 0.1 } });
    });

    it('should add each turn cost to the total', () => {
      const merged = mergeReportedUsage(mergeReportedUsage(null, costOnly(0.1)), costOnly(0.25));

      expect(merged).toMatchObject({ cost: { amount: 0.25 }, totalCost: { amount: 0.35 } });
    });

    it('should keep the costs when a later context report arrives', () => {
      const merged = mergeReportedUsage(mergeReportedUsage(null, costOnly(0.1)), context(9));

      expect(merged).toMatchObject({ percentage: 9, cost: { amount: 0.1 }, totalCost: { amount: 0.1 } });
    });

    it('should restart the total from the latest turn when the currency changes', () => {
      const merged = mergeReportedUsage(mergeReportedUsage(null, costOnly(0.1, 'credit')), costOnly(2, 'USD'));

      expect(merged.totalCost).toEqual({ amount: 2, currency: 'USD' });
    });
  });

});
