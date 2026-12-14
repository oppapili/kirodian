import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPInitializeResponse } from '@/providers/acp';
import {
  advertisesKiroForkByMessageId,
  advertisesKiroSessionListAndDelete,
  assertKiroSessionOpenable,
  resolveKiroInitializedEngine,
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

function readInitializeResponse(name: string): ACPInitializeResponse {
  const file = path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp', name);
  return JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n')[0]).result;
}

describe('resolveKiroInitializedEngine', () => {
  it('should read V3 from the kiro metadata of a real V3 initialize response', () => {
    expect(resolveKiroInitializedEngine('v3', readInitializeResponse('initialize-v3.jsonl'))).toBe('v3');
  });

  it('should read V2 from a real V2 initialize response, which has no kiro metadata', () => {
    expect(resolveKiroInitializedEngine('v2', readInitializeResponse('initialize-v2.jsonl'))).toBe('v2');
  });

  it('should fail with the selected and the actual engine when V3 was selected but V2 answered', () => {
    expect(() => resolveKiroInitializedEngine('v3', readInitializeResponse('initialize-v2.jsonl')))
      .toThrow(/V3.*V2/s);
  });

  it('should fail when V2 was selected but V3 answered', () => {
    expect(() => resolveKiroInitializedEngine('v2', readInitializeResponse('initialize-v3.jsonl')))
      .toThrow(/V2.*V3/s);
  });

  it.each(['v2', 'v3'] as const)(
    'should not report an engine mismatch for a not-logged-in %s start, whose initialize carries no kiro metadata',
    selected => {
      expect(resolveKiroInitializedEngine(selected, readInitializeResponse('unauthenticated.jsonl'))).toBe(selected);
    },
  );

  it('should trust the selection when the connection gives no initialize response', () => {
    expect(resolveKiroInitializedEngine('v3', undefined)).toBe('v3');
  });
});

describe('advertisesKiroForkByMessageId', () => {
  it('should accept the fork capability that names _meta.kiro.messageId', () => {
    const response = {
      agentCapabilities: { sessionCapabilities: { fork: { _meta: { kiro: { messageId: true } } } } },
      protocolVersion: 1,
    } as ACPInitializeResponse;

    expect(advertisesKiroForkByMessageId(response)).toBe(true);
  });

  it('should refuse a fork capability without the message id', () => {
    const response = {
      agentCapabilities: { sessionCapabilities: { fork: {} } },
      protocolVersion: 1,
    } as ACPInitializeResponse;

    expect(advertisesKiroForkByMessageId(response)).toBe(false);
  });

  it('should refuse an initialize response that lists no fork', () => {
    expect(advertisesKiroForkByMessageId({ protocolVersion: 1 } as ACPInitializeResponse)).toBe(false);
  });
});

describe('advertisesKiroSessionListAndDelete', () => {
  const withCapabilities = (sessionCapabilities: Record<string, unknown>) => (
    { agentCapabilities: { sessionCapabilities }, protocolVersion: 1 } as ACPInitializeResponse
  );

  it('should accept a response that advertises both list and delete', () => {
    expect(advertisesKiroSessionListAndDelete(withCapabilities({ delete: {}, list: {} }))).toBe(true);
  });

  it('should refuse the V2 response whose session capabilities are empty', () => {
    expect(advertisesKiroSessionListAndDelete(withCapabilities({}))).toBe(false);
  });

  it('should refuse a response that advertises only list', () => {
    expect(advertisesKiroSessionListAndDelete(withCapabilities({ list: {} }))).toBe(false);
  });
});
