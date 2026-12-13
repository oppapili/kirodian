import { normalizeKiroSessionModelMetadata } from '@/providers/kiro/execution/KiroSessionModelMetadata';

// Shape taken from a kiro-cli 3.1.0 `session/new` response (configOptions, category "model").
const V3_RESPONSE = {
  configOptions: [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: 'claude-sonnet-5.5',
      options: [
        {
          value: 'claude-sonnet-5.5',
          name: 'Claude Sonnet 5.5',
          description: 'Sonnet',
          _meta: { kiro: { rateMultiplier: 1.3, rateUnit: 'Credit', hasEffort: false } },
        },
        { value: 'plain', name: 'Plain', description: 'No meta' },
      ],
    },
  ],
};

describe('normalizeKiroSessionModelMetadata rate', () => {
  it('it should read rateMultiplier and rateUnit from V3 configOptions _meta.kiro', () => {
    const { models } = normalizeKiroSessionModelMetadata(V3_RESPONSE as never);

    expect(models[0]).toMatchObject({ rateMultiplier: 1.3, rateUnit: 'Credit' });
  });

  it('it should omit rate fields when the option has no _meta.kiro', () => {
    const { models } = normalizeKiroSessionModelMetadata(V3_RESPONSE as never);

    expect(models[1]).not.toHaveProperty('rateMultiplier');
  });
});
