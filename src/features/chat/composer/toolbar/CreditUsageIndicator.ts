import type { UsageInfo } from '@/core/types';
import { t } from '@/i18n/i18n';

/** Billing unit kiro-cli reports; other units are shown as reported. */
const CREDIT_UNIT = 'credit';

/** Read-only toolbar chip showing the session's credit consumption; hidden until a provider reports a cost. */
export class CreditUsageIndicator {
  private container: HTMLElement;

  constructor(parentEl: HTMLElement) {
    this.container = parentEl.createDiv({ cls: 'claudian-credit-usage claudian-hidden' });
    // Obsidian shows aria-label as the tooltip.
    this.container.setAttribute('role', 'group');
  }

  update(usage: UsageInfo | null): void {
    const { cost, totalCost } = usage ?? {};
    if (!cost || !totalCost || totalCost.amount <= 0) {
      this.container.addClass('claudian-hidden');
      return;
    }
    this.container.removeClass('claudian-hidden');
    const unit = totalCost.currency === CREDIT_UNIT ? t('chat.credit.unit') : totalCost.currency;
    this.container.setText(`${this.#format(totalCost.amount)} ${unit}`);
    const label = t('chat.credit.tooltip', {
      turn: this.#format(cost.amount),
      total: this.#format(totalCost.amount),
      unit,
    });
    this.container.setAttribute('aria-label', label);
  }

  #format(amount: number): string {
    return amount > 0 && amount < 0.01 ? '<0.01' : amount.toFixed(2);
  }
}
