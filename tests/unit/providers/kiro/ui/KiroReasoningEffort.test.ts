import { KiroExecutionSession } from '@/providers/kiro/execution/KiroExecutionSession';
import {
  encodeKiroModelId,
  type KiroDiscoveredModel,
} from '@/providers/kiro/models';
import {
  getKiroProviderSettings,
  updateCurrentKiroCatalog,
} from '@/providers/kiro/settings';
import { kiroChatUIConfig } from '@/providers/kiro/ui/KiroChatUIConfig';

const efforts = (...values: string[]) => values.map(value => ({
  label: value,
  value,
}));

function model(
  rawId: string,
  overrides: Partial<KiroDiscoveredModel> = {},
): KiroDiscoveredModel {
  return {
    displayName: rawId,
    rawId,
    reasoningEfforts: [],
    reasoningMetadataResolved: true,
    supportsReasoning: false,
    ...overrides,
  };
}

const EFFORT_MODEL = model('effort-model', {
  reasoningEfforts: efforts('low', 'medium', 'high', 'xhigh'),
  supportsReasoning: true,
});
const PLAIN_MODEL = model('plain-model');

function settingsWith(models: KiroDiscoveredModel[]): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  updateCurrentKiroCatalog(settings, {
    defaultModelId: null,
    fingerprint: 'test',
    models,
    refreshedAt: 1,
  });
  return settings;
}

const effortId = encodeKiroModelId('effort-model');
const plainId = encodeKiroModelId('plain-model');

describe('Kiro Effort selection (#85)', () => {
  it('it should offer Effort options for a model that supports Effort', () => {
    const settings = settingsWith([EFFORT_MODEL, PLAIN_MODEL]);

    expect(kiroChatUIConfig.getReasoningOptions(effortId, settings).map(o => o.value))
      .toEqual(['low', 'medium', 'high', 'xhigh']);
  });

  it('it should report Effort as supported for a model that supports Effort', () => {
    const settings = settingsWith([EFFORT_MODEL, PLAIN_MODEL]);

    expect(kiroChatUIConfig.supportsReasoningEffort(effortId, settings)).toBe(true);
  });

  it('it should hide Effort for a model that does not support Effort', () => {
    const settings = settingsWith([EFFORT_MODEL, PLAIN_MODEL]);

    expect(kiroChatUIConfig.supportsReasoningEffort(plainId, settings)).toBe(false);
  });

  it('it should start at medium when the user has chosen nothing', () => {
    const settings = settingsWith([EFFORT_MODEL]);

    expect(kiroChatUIConfig.getDefaultReasoningValue(effortId, settings)).toBe('medium');
  });

  it('it should start at medium even when the model declares a different default', () => {
    const settings = settingsWith([{ ...EFFORT_MODEL, defaultReasoningEffort: 'high' }]);

    expect(kiroChatUIConfig.getDefaultReasoningValue(effortId, settings)).toBe('medium');
  });

  it('it should fall back to the declared default when medium is not offered', () => {
    const settings = settingsWith([model('effort-model', {
      defaultReasoningEffort: 'high',
      reasoningEfforts: efforts('high', 'max'),
      supportsReasoning: true,
    })]);

    expect(kiroChatUIConfig.getDefaultReasoningValue(effortId, settings)).toBe('high');
  });

  it('it should return an empty Effort value for a model that does not support Effort', () => {
    const settings = settingsWith([EFFORT_MODEL, PLAIN_MODEL]);
    settings.effortLevel = 'high';

    kiroChatUIConfig.applyModelDefaults(plainId, settings);

    expect(settings.effortLevel).toBe('');
  });

  it('it should start at medium when switching from an unsupported model to a supported one', () => {
    const settings = settingsWith([EFFORT_MODEL, PLAIN_MODEL]);
    kiroChatUIConfig.applyModelDefaults(plainId, settings);

    kiroChatUIConfig.applyModelDefaults(effortId, settings);

    expect(settings.effortLevel).toBe('medium');
  });

  it('it should keep the Effort the user picked for that model', () => {
    const settings = settingsWith([EFFORT_MODEL]);

    kiroChatUIConfig.applyReasoningSelection(effortId, 'xhigh', settings);

    expect(kiroChatUIConfig.getDefaultReasoningValue(effortId, settings)).toBe('xhigh');
  });

  it('it should ignore a chosen Effort the model does not offer', () => {
    const settings = settingsWith([EFFORT_MODEL]);

    kiroChatUIConfig.applyReasoningSelection(effortId, 'max', settings);

    expect(getKiroProviderSettings(settings).preferredReasoningByModel['effort-model'])
      .toBeUndefined();
  });
});

describe('KiroExecutionSession reasoning effort request', () => {
  function resolve(
    settings: Record<string, unknown>,
    rawModelId: string,
    requested: string | undefined,
  ): string | null {
    const resolver = (KiroExecutionSession.prototype as unknown as {
      resolveReasoningEffort(this: unknown, id: string, value?: string): string | null;
    }).resolveReasoningEffort;
    const host = {
      config: (settings.providerConfigs as Record<string, Record<string, unknown>>).kiro,
      selection: { referencedModelIds: [] },
    };
    return resolver.call({ host }, rawModelId, requested);
  }

  it('it should send the selected Effort for a model that supports it', () => {
    const settings = settingsWith([EFFORT_MODEL]);

    expect(resolve(settings, 'effort-model', 'xhigh')).toBe('xhigh');
  });

  it('it should send no Effort for a model that does not support it', () => {
    const settings = settingsWith([PLAIN_MODEL]);

    expect(resolve(settings, 'plain-model', 'medium')).toBeNull();
  });
});
