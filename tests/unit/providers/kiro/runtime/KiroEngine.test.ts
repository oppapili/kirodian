import {
  assertKiroSessionOpenable,
  resolveKiroLaunchEngine,
} from '@/providers/kiro/runtime/KiroEngine';
import { buildPersistedKiroProviderState, parseKiroProviderState } from '@/providers/kiro/types';

describe('resolveKiroLaunchEngine', () => {
  it('should read v3 from --agent-engine', () => {
    expect(resolveKiroLaunchEngine(['acp', '--agent-engine', 'v3'])).toBe('v3');
  });

  it('should read v2 from --agent-engine', () => {
    expect(resolveKiroLaunchEngine(['acp', '--agent-engine', 'v2'])).toBe('v2');
  });

  it('should treat a launch without the flag as v2', () => {
    expect(resolveKiroLaunchEngine(['acp'])).toBe('v2');
  });
});

describe('assertKiroSessionOpenable', () => {
  it('should refuse a v3 session under the v2 engine and name the reason', () => {
    expect(() => assertKiroSessionOpenable('v3', 'v2', 'sess_1')).toThrow(/created by the V3 engine/);
  });

  it('should open a v2 session under the v2 engine', () => {
    expect(() => assertKiroSessionOpenable('v2', 'v2', 'id')).not.toThrow();
  });

  it('should treat a session without a stored engine as v2', () => {
    expect(() => assertKiroSessionOpenable(undefined, 'v2', 'id')).not.toThrow();
  });

  it('should let the v3 engine open a v2 session', () => {
    expect(() => assertKiroSessionOpenable('v2', 'v3', 'id')).not.toThrow();
  });
});

describe('Kiro provider state engine', () => {
  it('should persist and parse the engine', () => {
    const state = buildPersistedKiroProviderState({ engine: 'v3' });

    expect(parseKiroProviderState(state)).toEqual({ engine: 'v3' });
  });

  it('should drop an unknown engine value', () => {
    expect(parseKiroProviderState({ engine: 'v9' })).toEqual({});
  });
});
