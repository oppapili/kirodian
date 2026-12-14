import { createProviderHostFixture } from '@test/helpers/providerRuntimeHost';

import {
  renderLastEnabledProviderWarning,
  renderProviderModelEnablementWarning,
} from '@/shared/settings/ProviderModelEnablementWarning';

describe('renderProviderModelEnablementWarning', () => {
  it('shows only while the provider is enabled without an available model', async () => {
    let enabled = true;
    let hasModels = false;
    const warningEl = createElement();
    const notifyProviderModelOptionsChanged = vi.fn();
    const container = {
      createDiv: vi.fn(() => warningEl),
    } as unknown as HTMLElement;

    const warning = renderProviderModelEnablementWarning(
      container,
      {
        plugin: (await createProviderHostFixture()).host,
        renderAgentSkillSettings: vi.fn(),
        renderCustomContextLimits: vi.fn(),
        getSavedProviderSessions: async () => new Map(),
        deleteSavedConversation: async () => undefined,
        notifyProviderModelOptionsChanged,
      },
      {
        getHasEnabledModels: () => hasModels,
        getIsEnabled: () => enabled,
        providerId: 'kiro',
        providerName: 'Kiro',
      },
    );

    expect(container.createDiv).toHaveBeenCalledWith({
      cls: expect.stringContaining('claudian-setting-validation-warning'),
      text: 'No Kiro models are enabled. Go to Models below and enable at least one model.',
    });
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', false);

    hasModels = true;
    warning.context.notifyProviderModelOptionsChanged('kiro');
    expect(notifyProviderModelOptionsChanged).toHaveBeenCalledWith('kiro');
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);

    hasModels = false;
    enabled = false;
    warning.refresh();
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);
  });
});

describe('renderLastEnabledProviderWarning', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows accessibly for ten seconds and then hides', () => {
    const warningEl = createElement();
    const container = {
      createDiv: vi.fn(() => warningEl),
    } as unknown as HTMLElement;

    const warning = renderLastEnabledProviderWarning(container);

    expect(container.createDiv).toHaveBeenCalledWith({
      attr: {
        'aria-live': 'polite',
        role: 'status',
      },
      cls: expect.stringContaining('claudian-setting-validation-warning'),
      text: 'At least one provider must remain enabled for Kirodian to work.',
    });
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);

    warning.showFor();
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', false);

    vi.advanceTimersByTime(9_999);
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', false);

    vi.advanceTimersByTime(1);
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);
  });

  it('restarts the timer on repeated attempts and supports immediate hiding', () => {
    const warningEl = createElement();
    const container = {
      createDiv: vi.fn(() => warningEl),
    } as unknown as HTMLElement;
    const warning = renderLastEnabledProviderWarning(container);

    warning.showFor();
    vi.advanceTimersByTime(9_000);
    warning.showFor();
    vi.advanceTimersByTime(1_000);
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', false);

    warning.hide();
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);
    vi.advanceTimersByTime(10_000);
    expect(warningEl.toggleClass).toHaveBeenLastCalledWith('claudian-hidden', true);
  });
});

function createElement(): Pick<HTMLElement, 'toggleClass'> {
  return {
    toggleClass: vi.fn(),
  } as unknown as Pick<HTMLElement, 'toggleClass'>;
}
