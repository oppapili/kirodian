/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { within } from '@testing-library/dom';

import type { UsageInfo } from '@/core/types';
import { CreditUsageIndicator } from '@/features/chat/composer/toolbar/CreditUsageIndicator';

const hiddenStyle = document.head.appendChild(document.createElement('style'));
hiddenStyle.textContent = '.claudian-hidden { display: none; }';

afterEach(() => {
  document.body.replaceChildren();
});

const usage = (turn: number, total: number): UsageInfo => ({
  contextTokens: 0,
  contextWindow: 0,
  cost: { amount: turn, currency: 'credit' },
  inputTokens: 0,
  percentage: 0,
  totalCost: { amount: total, currency: 'credit' },
});

describe('CreditUsageIndicator', () => {
  it('should stay hidden until a cost is reported', () => {
    const host = document.body.createDiv();
    const indicator = new CreditUsageIndicator(host);

    indicator.update({ contextTokens: 0, contextWindow: 0, inputTokens: 0, percentage: 5 });

    expect(within(host).queryByRole('group')).toBeNull();
  });

  it('should show the session total with the turn and total in its label', async () => {
    const host = document.body.createDiv();
    const indicator = new CreditUsageIndicator(host);

    indicator.update(usage(0.05, 0.35));

    const chip = within(host).getByRole('group', { name: 'Credits: 0.05 credits this turn / 0.35 credits this session' });
    expect(within(chip).getByText('0.35 credits')).toBeDefined();
    expect((await axe(host)).violations).toEqual([]);
  });

  it('should show a tiny turn cost as below one hundredth', () => {
    const host = document.body.createDiv();
    const indicator = new CreditUsageIndicator(host);

    indicator.update(usage(0.004, 0.004));

    expect(within(host).getByText('<0.01 credits')).toBeDefined();
  });

  it('should hide again when the usage is cleared', () => {
    const host = document.body.createDiv();
    const indicator = new CreditUsageIndicator(host);
    indicator.update(usage(0.05, 0.05));

    indicator.update(null);

    expect(within(host).queryByRole('group')).toBeNull();
  });
});
