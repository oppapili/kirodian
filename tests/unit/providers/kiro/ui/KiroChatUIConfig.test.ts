import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  getKiroProviderSettings,
  reconcileKiroSessionAgentModes,
  updateCurrentKiroAgentModes,
  updateCurrentKiroCatalog,
  updateKiroProviderSettings,
} from '@/providers/kiro/settings';
import { kiroChatUIConfig } from '@/providers/kiro/ui/KiroChatUIConfig';

function settingsWithModes(): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  updateCurrentKiroAgentModes(settings, {
    currentModeId: 'kiro_default',
    modes: [
      { id: 'kiro_default', name: 'Default' },
      { id: 'kiro_planner', name: 'Planner', description: 'Plans first' },
      { id: 'kiro_guide', name: 'Guide' },
      { id: 'taskmaster', name: 'Taskmaster' },
    ],
  });
  return settings;
}

describe('kiroChatUIConfig.getModeSelector', () => {
  it('returns null when the session has advertised no modes yet', () => {
    expect(kiroChatUIConfig.getModeSelector?.({})).toBeNull();
  });

  it('builds a selector from every advertised availableMode', () => {
    const config = kiroChatUIConfig.getModeSelector?.(settingsWithModes());

    expect(config).not.toBeNull();
    expect(config?.label).toBe('Agent');
    expect(config?.options.map((option) => option.value)).toEqual([
      'kiro_default',
      'kiro_planner',
      'kiro_guide',
      'taskmaster',
    ]);
    expect(config?.options[1]).toEqual({
      value: 'kiro_planner',
      label: 'Planner',
      description: 'Plans first',
    });
  });

  it('defaults the value to the session currentModeId when nothing is selected', () => {
    const config = kiroChatUIConfig.getModeSelector?.(settingsWithModes());
    expect(config?.value).toBe('kiro_default');
  });

  it('reflects an explicit selection in the value', () => {
    const settings = settingsWithModes();
    kiroChatUIConfig.applyModeSelection?.('taskmaster', settings);
    expect(getKiroProviderSettings(settings).selectedAgentMode).toBe('taskmaster');
    expect(kiroChatUIConfig.getModeSelector?.(settings)?.value).toBe('taskmaster');
  });

  it('ignores an unknown id so the execution layer never drives an invalid set_mode', () => {
    const settings = settingsWithModes();
    kiroChatUIConfig.applyModeSelection?.('not_a_real_mode', settings);
    expect(getKiroProviderSettings(settings).selectedAgentMode).toBeNull();
    // Falls back to currentModeId rather than the rejected id.
    expect(kiroChatUIConfig.getModeSelector?.(settings)?.value).toBe('kiro_default');
  });

  it('is independent of the permission (normal/yolo) toggle', () => {
    const settings = settingsWithModes();
    kiroChatUIConfig.applyModeSelection?.('kiro_guide', settings);
    kiroChatUIConfig.applyPermissionMode?.('yolo', settings);

    expect(kiroChatUIConfig.resolvePermissionMode?.(settings)).toBe('yolo');
    expect(kiroChatUIConfig.getModeSelector?.(settings)?.value).toBe('kiro_guide');
    expect(getKiroProviderSettings(settings).selectedAgentMode).toBe('kiro_guide');
  });

  it('drops a persisted selection once the mode leaves availableModes', () => {
    const settings = settingsWithModes();
    kiroChatUIConfig.applyModeSelection?.('taskmaster', settings);

    // The next session no longer advertises taskmaster.
    updateKiroProviderSettings(settings, {
      agentModesByHost: {},
    });
    updateCurrentKiroAgentModes(settings, {
      currentModeId: 'kiro_default',
      modes: [
        { id: 'kiro_default', name: 'Default' },
        { id: 'kiro_planner', name: 'Planner' },
      ],
    });

    // Selection persists in storage but must not be surfaced as a sendable value.
    expect(kiroChatUIConfig.getModeSelector?.(settings)?.value).toBe('kiro_default');
  });

  it('sources the catalog∪session union and lets a session-only mode be selected', () => {
    const settings: Record<string, unknown> = {};
    // Prefetched CLI catalog (primary source).
    updateCurrentKiroAgentModes(settings, {
      currentModeId: 'kiro_default',
      modes: [
        { id: 'kiro_default', name: 'kiro_default' },
        { id: 'kirocrew', name: 'kirocrew' },
      ],
    });
    // A live session advertises an extra mode absent from the CLI catalog; it is
    // folded into the same snapshot as a supplement.
    reconcileKiroSessionAgentModes(settings, {
      currentModeId: 'kiro_default',
      modes: [
        { id: 'kiro_default', name: 'kiro_default' },
        { id: 'session_only', name: 'session_only' },
      ],
    });

    const config = kiroChatUIConfig.getModeSelector?.(settings);
    // Catalog agents lead (primary), the session-only mode is appended (supplement).
    expect(config?.options.map((option) => option.value)).toEqual([
      'kiro_default',
      'kirocrew',
      'session_only',
    ]);

    // A session-supplemented id is part of the known union, so selecting it sticks.
    kiroChatUIConfig.applyModeSelection?.('session_only', settings);
    expect(getKiroProviderSettings(settings).selectedAgentMode).toBe('session_only');
    expect(kiroChatUIConfig.getModeSelector?.(settings)?.value).toBe('session_only');
  });

  it('never surfaces a currentModeId that is absent from the rendered options', () => {
    const settings: Record<string, unknown> = {};
    updateCurrentKiroAgentModes(settings, {
      // currentModeId points at an id that is NOT in modes (a stale/mismatched snapshot).
      currentModeId: 'ghost_mode',
      modes: [
        { id: 'kiro_default', name: 'Default' },
        { id: 'kiro_planner', name: 'Planner' },
      ],
    });

    const config = kiroChatUIConfig.getModeSelector?.(settings);
    // The guarded fallback rejects the unlisted currentModeId and shows the first option.
    expect(config?.value).toBe('kiro_default');
    expect(config?.options.map((option) => option.value)).not.toContain('ghost_mode');
  });
});

describe('kiroChatUIConfig.getModelSelectorLock', () => {
  let tmpRoot: string;
  let globalDir: string;
  let localDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-uiconfig-lock-'));
    globalDir = path.join(tmpRoot, 'global', '.kiro', 'agents');
    localDir = path.join(tmpRoot, 'local', '.kiro', 'agents');
    fs.mkdirSync(globalDir, { recursive: true });
    fs.mkdirSync(localDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function writeAgentJson(dir: string, id: string, model: unknown): void {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ model }), 'utf8');
  }

  function settingsWithAgentDirs(currentModeId: string): Record<string, unknown> {
    const settings: Record<string, unknown> = {};
    updateCurrentKiroAgentModes(settings, {
      currentModeId,
      directories: { globalDir, localDir },
      modes: [
        { id: 'kiro_default', name: 'Default' },
        { id: 'kirocrew', name: 'kirocrew' },
      ],
    });
    return settings;
  }

  it('returns a lock when the selected custom agent pins a model (auto)', () => {
    writeAgentJson(globalDir, 'kirocrew', 'auto');
    const settings = settingsWithAgentDirs('kirocrew');

    const lock = kiroChatUIConfig.getModelSelectorLock?.(settings);

    expect(lock).toEqual({
      lockedToModelId: 'kiro/auto',
      reason: 'Model is fixed to "auto" by agent "kirocrew"',
    });
  });

  it('returns null for a built-in agent that has no json', () => {
    const settings = settingsWithAgentDirs('kiro_default');

    expect(kiroChatUIConfig.getModelSelectorLock?.(settings)).toBeNull();
  });

  it('returns null when the session has advertised no agent directories', () => {
    const settings: Record<string, unknown> = {};
    updateCurrentKiroAgentModes(settings, {
      currentModeId: 'kirocrew',
      modes: [{ id: 'kirocrew', name: 'kirocrew' }],
    });

    expect(kiroChatUIConfig.getModelSelectorLock?.(settings)).toBeNull();
  });

  it('returns null when no agent modes exist yet', () => {
    expect(kiroChatUIConfig.getModelSelectorLock?.({})).toBeNull();
  });

  it('locks to an explicitly selected custom agent over the session current mode', () => {
    writeAgentJson(globalDir, 'kirocrew', 'claude-opus-5');
    const settings = settingsWithAgentDirs('kiro_default');
    kiroChatUIConfig.applyModeSelection?.('kirocrew', settings);

    const lock = kiroChatUIConfig.getModelSelectorLock?.(settings);

    expect(lock).toEqual({
      lockedToModelId: 'kiro/claude-opus-5',
      reason: 'Model is fixed to "claude-opus-5" by agent "kirocrew"',
    });
  });
});

describe('V3 agent modes in the selector', () => {
  function v3Settings(): Record<string, unknown> {
    const settings = settingsWithModes();
    reconcileKiroSessionAgentModes(settings, {
      currentModeId: 'vibe',
      modes: [
        { id: 'vibe', name: 'Default' },
        { id: 'plan', name: 'Plan' },
        { id: 'autonomous', name: 'Autonomous', description: 'Autonomous agent execution' },
      ],
    }, true);
    return settings;
  }

  it('replaces the V2 agent-list ids with the V3 session modes', () => {
    const config = kiroChatUIConfig.getModeSelector?.(v3Settings());

    expect(config?.options.map((option) => option.value)).toEqual(['vibe', 'plan', 'autonomous']);
  });

  it('warns on the autonomous mode that it can act without approval', () => {
    const config = kiroChatUIConfig.getModeSelector?.(v3Settings());

    expect(config?.options.find((option) => option.value === 'autonomous')?.description)
      .toContain('without asking for approval');
  });

  it('does not add a warning to other modes', () => {
    const config = kiroChatUIConfig.getModeSelector?.(v3Settings());

    expect(config?.options.find((option) => option.value === 'plan')?.description).toBeUndefined();
  });
});

describe('kiroChatUIConfig.getCompactAdvice', () => {
  it('should keep the default /compact advice on V2', () => {
    const settings: Record<string, unknown> = {};
    updateKiroProviderSettings(settings, { acpEngine: 'v2' });
    expect(kiroChatUIConfig.getCompactAdvice?.(settings)).toBeNull();
  });

  it('should point V3 at the compact command, not /compact', () => {
    const settings: Record<string, unknown> = {};
    updateKiroProviderSettings(settings, { acpEngine: 'v3' });
    expect(kiroChatUIConfig.getCompactAdvice?.(settings)).not.toContain('/compact');
  });
});

describe('kiroChatUIConfig.getModelOptions rate display', () => {
  function settingsWithCatalog(
    models: Array<Record<string, unknown>>,
  ): Record<string, unknown> {
    const settings: Record<string, unknown> = {};
    updateCurrentKiroCatalog(settings, {
      defaultModelId: null,
      fingerprint: 'test',
      models: models.map(model => ({
        reasoningEfforts: [],
        supportsReasoning: false,
        ...model,
      })) as never,
      refreshedAt: 1,
    });
    return settings;
  }

  it('append the rate with its unit to the description', () => {
    const settings = settingsWithCatalog([
      { description: 'Sonnet', displayName: 'Sonnet', rateMultiplier: 1.3, rateUnit: 'Credit', rawId: 'sonnet' },
    ]);

    expect(kiroChatUIConfig.getModelOptions(settings)[0].description).toBe('Sonnet · 1.3 Credit');
  });

  it('leave the description unchanged when no rate is known', () => {
    const settings = settingsWithCatalog([
      { description: 'Sonnet', displayName: 'Sonnet', rawId: 'sonnet' },
    ]);

    expect(kiroChatUIConfig.getModelOptions(settings)[0].description).toBe('Sonnet');
  });
});

describe('kiroChatUIConfig permission modes (Accept file changes)', () => {
  const v3 = () => {
    const settings: Record<string, unknown> = {};
    updateKiroProviderSettings(settings, { acpEngine: 'v3' });
    return settings;
  };
  const v2 = () => {
    const settings: Record<string, unknown> = {};
    updateKiroProviderSettings(settings, { acpEngine: 'v2' });
    return settings;
  };

  it('should offer Safe, Accept file changes and YOLO in that order on V3', () => {
    const values = kiroChatUIConfig.getPermissionModeOptions?.(v3())?.map(option => option.value);

    expect(values).toEqual(['normal', 'accept-edits', 'yolo']);
  });

  it('should not offer Accept file changes on V2', () => {
    const values = kiroChatUIConfig.getPermissionModeOptions?.(v2())?.map(option => option.value);

    expect(values).toEqual(['normal', 'yolo']);
  });

  it('should not mark Accept file changes as bypassing approvals', () => {
    const option = kiroChatUIConfig.getPermissionModeOptions?.(v3())?.find(o => o.value === 'accept-edits');

    expect(option?.bypassesApprovals).toBeUndefined();
  });

  it('should keep a stored accept-edits value on V3', () => {
    expect(kiroChatUIConfig.resolvePermissionMode?.({ ...v3(), permissionMode: 'accept-edits' })).toBe('accept-edits');
  });

  it('should fall back to Safe for a stored accept-edits value on V2', () => {
    expect(kiroChatUIConfig.resolvePermissionMode?.({ ...v2(), permissionMode: 'accept-edits' })).toBe('normal');
  });

  it.each(['normal', 'yolo'])('should keep a stored %s value unchanged', mode => {
    expect(kiroChatUIConfig.resolvePermissionMode?.({ ...v3(), permissionMode: mode })).toBe(mode);
  });

  it('should store accept-edits when it is chosen', () => {
    const settings: Record<string, unknown> = {};
    kiroChatUIConfig.applyPermissionMode?.('accept-edits', settings);

    expect(settings.permissionMode).toBe('accept-edits');
  });
});
