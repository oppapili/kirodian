// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/config-*.jsonl"]}
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPSessionConfigOption } from '@/providers/acp';
import {
  applyKiroV3Configuration,
  hasKiroModelConfigOption,
  type KiroV3DesiredConfiguration,
  type KiroV3SessionState,
  pickKiroEffortConfigValue,
  pickKiroModelConfigValue,
  resolveKiroV3ModeId,
} from '@/providers/kiro/execution/KiroSessionConfigOptions';

interface Frame {
  result?: {
    configOptions?: ACPSessionConfigOption[];
    modes?: { availableModes: { id: string }[]; currentModeId: string };
  };
}

function loadFrames(name: string): Frame[] {
  const file = path.join(__dirname, '../../../../fixtures/providers/kiro/acp', name);
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Frame);
}

const V3 = loadFrames('config-v3.jsonl');
const V2 = loadFrames('config-v2.jsonl');
const V3_NEW_OPTIONS = V3[0].result!.configOptions!;
const V3_MODE_IDS = new Set(V3[0].result!.modes!.availableModes.map(mode => mode.id));
// The response to set_config_option model=claude-sonnet-5.5: effortLevel now appears.
const V3_AFTER_MODEL_OPTIONS = V3[1].result!.configOptions!;

describe('hasKiroModelConfigOption', () => {
  it('should detect a V3 session by its model config option', () => {
    expect(hasKiroModelConfigOption(V3_NEW_OPTIONS)).toBe(true);
  });

  it('should treat a V2 session response (no configOptions) as not V3', () => {
    expect(hasKiroModelConfigOption(V2[0].result!.configOptions)).toBe(false);
  });
});

describe('pickKiroModelConfigValue', () => {
  it('should return the model when the option lists it and it differs from the current one', () => {
    expect(pickKiroModelConfigValue(V3_NEW_OPTIONS, 'claude-sonnet-5.5')).toBe('claude-sonnet-5.5');
  });

  it('should return null when the model is already current', () => {
    expect(pickKiroModelConfigValue(V3_NEW_OPTIONS, 'auto')).toBeNull();
  });

  it('should return null for a model the option does not list', () => {
    expect(pickKiroModelConfigValue(V3_NEW_OPTIONS, 'not-a-model')).toBeNull();
  });
});

describe('pickKiroEffortConfigValue', () => {
  it('should return no effort when the session advertises no effortLevel', () => {
    expect(pickKiroEffortConfigValue(V3_NEW_OPTIONS, ['low'])).toBeNull();
  });

  it('should return the first requested value the option lists', () => {
    expect(pickKiroEffortConfigValue(V3_AFTER_MODEL_OPTIONS, ['low'])).toBe('low');
  });

  it('should skip a value the option does not list and fall back to the next candidate', () => {
    expect(pickKiroEffortConfigValue(V3_AFTER_MODEL_OPTIONS, ['bogus', 'max'])).toBe('max');
  });

  it('should return null when no candidate is listed', () => {
    expect(pickKiroEffortConfigValue(V3_AFTER_MODEL_OPTIONS, ['bogus'])).toBeNull();
  });

  it('should return null when the effort is already current', () => {
    expect(pickKiroEffortConfigValue(V3_AFTER_MODEL_OPTIONS, ['high'])).toBeNull();
  });
});

describe('resolveKiroV3ModeId', () => {
  it('should map kiro_planner to plan', () => {
    expect(resolveKiroV3ModeId('kiro_planner', V3_MODE_IDS)).toEqual({ modeId: 'plan' });
  });

  it('should map kiro_default to vibe', () => {
    expect(resolveKiroV3ModeId('kiro_default', V3_MODE_IDS)).toEqual({ modeId: 'vibe' });
  });

  it('should pass a native V3 id through when the session lists it', () => {
    expect(resolveKiroV3ModeId('autonomous', V3_MODE_IDS)).toEqual({ modeId: 'autonomous' });
  });

  it('should not send an id the session does not list, and say why', () => {
    expect(resolveKiroV3ModeId('semantic_reviewer', V3_MODE_IDS)).toEqual({
      reason: expect.stringContaining('semantic_reviewer') as string,
    });
  });

  it('should not send a mapped id the session does not list', () => {
    expect(resolveKiroV3ModeId('kiro_planner', new Set(['vibe']))).toEqual({
      reason: expect.stringContaining('plan') as string,
    });
  });
});

describe('applyKiroV3Configuration', () => {
  function setup() {
    const state: KiroV3SessionState = {
      configOptions: V3_NEW_OPTIONS,
      currentModeId: 'vibe',
      modeIds: V3_MODE_IDS,
    };
    const setConfigOption = vi.fn()
      .mockResolvedValueOnce(V3[1].result)
      .mockResolvedValueOnce(V3[2].result);
    const setMode = vi.fn().mockResolvedValue({});
    return { native: { setConfigOption, setMode }, setConfigOption, setMode, state };
  }
  const desired = (overrides: Partial<KiroV3DesiredConfiguration>): KiroV3DesiredConfiguration => ({
    effortCandidates: [],
    mode: null,
    model: null,
    ...overrides,
  });

  it('should send the model with set_config_option', async () => {
    const { native, setConfigOption, state } = setup();

    await applyKiroV3Configuration(native, 'sess-1', state, desired({ model: 'claude-sonnet-5.5' }));

    expect(setConfigOption).toHaveBeenCalledWith({
      configId: 'model',
      sessionId: 'sess-1',
      value: 'claude-sonnet-5.5',
    });
  });

  it('should send the effort chosen from the option the model response advertised', async () => {
    const { native, setConfigOption, state } = setup();

    await applyKiroV3Configuration(
      native,
      'sess-1',
      state,
      desired({ effortCandidates: ['low'], model: 'claude-sonnet-5.5' }),
    );

    expect(setConfigOption).toHaveBeenLastCalledWith({
      configId: 'effortLevel',
      sessionId: 'sess-1',
      value: 'low',
    });
  });

  it('should not send an effort the session does not list', async () => {
    const { native, setConfigOption, state } = setup();

    await applyKiroV3Configuration(
      native,
      'sess-1',
      state,
      desired({ effortCandidates: ['bogus'], model: 'claude-sonnet-5.5' }),
    );

    expect(setConfigOption).toHaveBeenCalledTimes(1);
  });

  it('should send the mapped V3 mode instead of kiro_planner', async () => {
    const { native, setMode, state } = setup();

    await applyKiroV3Configuration(native, 'sess-1', state, desired({ mode: 'kiro_planner' }));

    expect(setMode).toHaveBeenCalledWith({ modeId: 'plan', sessionId: 'sess-1' });
  });

  it('should not send a mode the session is already in', async () => {
    const { native, setMode, state } = setup();

    await applyKiroV3Configuration(native, 'sess-1', state, desired({ mode: 'kiro_default' }));

    expect(setMode).not.toHaveBeenCalled();
  });

  it('should return a notice and send nothing for a mode the session does not list', async () => {
    const { native, setMode, state } = setup();

    const notices = await applyKiroV3Configuration(
      native,
      'sess-1',
      state,
      desired({ mode: 'semantic_reviewer' }),
    );

    expect([setMode.mock.calls.length, notices.length]).toEqual([0, 1]);
  });
});
