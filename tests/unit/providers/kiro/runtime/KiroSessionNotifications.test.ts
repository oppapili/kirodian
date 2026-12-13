// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/credit-*.jsonl"]}
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  KIRO_COMMANDS_AVAILABLE_NOTIFICATION_METHODS,
  KIRO_SKILL_PROMPT_SERVER_NAME,
  kiroMetadataToContextUsageNotification,
  kiroMetadataToTurnCompletionNotification,
  parseKiroAvailableCommandsNotification,
  parseKiroAvailableCommandsUpdate,
  parseKiroContextUsage,
  parseKiroTurnCost,
} from '@/providers/kiro/runtime/KiroSessionNotifications';

describe('parseKiroAvailableCommandsNotification', () => {
  it('subscribes to the _kiro.dev commands/available method', () => {
    expect(KIRO_COMMANDS_AVAILABLE_NOTIFICATION_METHODS).toContain(
      '_kiro.dev/commands/available',
    );
  });

  it('returns only well-formed command entries', () => {
    const params = {
      commands: [
        { name: '/agent', description: 'Select or list available agents' },
        { name: '/model' },
        { description: 'no name so dropped' },
        'not an object',
      ],
    };

    const result = parseKiroAvailableCommandsNotification(params);

    // Commands are normalized to SlashCommand form (leading slash stripped).
    expect(result?.map((command) => command.name)).toEqual(['agent', 'model']);
    expect(result?.every((command) => command.kind !== 'skill')).toBe(true);
  });

  it('returns null when the payload has no commands array', () => {
    expect(parseKiroAvailableCommandsNotification({})).toBeNull();
    expect(parseKiroAvailableCommandsNotification({ commands: 'x' })).toBeNull();
    expect(parseKiroAvailableCommandsNotification(null)).toBeNull();
  });

  // Regression (issue #7): Kiro ships agent skills in the `prompts` array of the
  // same notification, with `serverName: "skill:config"`. The previous parser read
  // only `commands`, so skills were never surfaced. These two tests pin the fix:
  // skills must be returned, tagged `kind: 'skill'`, and MCP prompts excluded.
  it('surfaces skill prompts (serverName skill:config) as kind:skill entries', () => {
    const params = {
      commands: [{ name: '/agent', description: 'Select or list available agents' }],
      prompts: [
        {
          name: 'hello-skill',
          description: 'A test skill that greets you',
          arguments: [],
          serverName: KIRO_SKILL_PROMPT_SERVER_NAME,
        },
      ],
    };

    const result = parseKiroAvailableCommandsNotification(params);
    const skills = result?.filter((entry) => entry.kind === 'skill');

    expect(skills).toEqual([
      expect.objectContaining({
        id: 'acp-skill:hello-skill',
        kind: 'skill',
        name: 'hello-skill',
        description: 'A test skill that greets you',
        source: 'sdk',
      }),
    ]);
  });

  it('excludes prompts from other servers (MCP prompts are not skills)', () => {
    const params = {
      commands: [{ name: '/model' }],
      prompts: [
        { name: 'kiro-skill', description: 'user skill', arguments: [], serverName: KIRO_SKILL_PROMPT_SERVER_NAME },
        { name: 'mcp-prompt', description: 'from an MCP server', arguments: [], serverName: 'some-mcp-server' },
        { description: 'prompt without a name', serverName: KIRO_SKILL_PROMPT_SERVER_NAME },
      ],
    };

    const result = parseKiroAvailableCommandsNotification(params);
    const skillNames = result?.filter((entry) => entry.kind === 'skill').map((entry) => entry.name);

    expect(skillNames).toEqual(['kiro-skill']);
  });

  it('tolerates a payload with no prompts field (commands only)', () => {
    const result = parseKiroAvailableCommandsNotification({
      commands: [{ name: '/agent' }],
    });

    expect(result).toHaveLength(1);
    expect(result?.[0]).toMatchObject({ name: 'agent' });
    expect(result?.some((entry) => entry.kind === 'skill')).toBe(false);
  });
});

// Minimal frames from kiro-cli 3.1.0 (V3) and 2.x (V2) prompt logs; names and paths removed.
const V2_METADATA = { sessionId: 's1', contextUsagePercentage: 12.407999992370605, reasoning: { support: 'unavailable', effortLevels: [] } };
const V3_CONTEXT_USAGE = {
  sessionUpdate: 'session_info_update',
  _meta: { kiro: { contextUsage: { usagePercentage: 2.8983002 }, kind: 'context_usage', usagePercentage: 2.8983002 } },
};

describe('kiro context usage notifications', () => {
  it('should read the V3 context_usage frame as a percentage-only usage', () => {
    expect(parseKiroContextUsage(V3_CONTEXT_USAGE)).toEqual({
      contextTokens: 0,
      contextWindow: 0,
      inputTokens: 0,
      percentage: 3,
    });
  });

  it('should read a V2 metadata frame through the same parser', () => {
    const notification = kiroMetadataToContextUsageNotification(V2_METADATA);

    expect(parseKiroContextUsage(notification?.update)?.percentage).toBe(12);
  });

  it('should ignore a V2 metadata frame without a percentage', () => {
    expect(kiroMetadataToContextUsageNotification({ sessionId: 's1', meteringUsage: [] })).toBeNull();
  });

  it('should ignore session_info_update frames of other kinds', () => {
    expect(parseKiroContextUsage({ sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'other' } } })).toBeNull();
  });

  it('should clamp the percentage to 0-100', () => {
    const update = { sessionUpdate: 'session_info_update', _meta: { kiro: { kind: 'context_usage', usagePercentage: 140 } } };

    expect(parseKiroContextUsage(update)?.percentage).toBe(100);
  });
});

describe('parseKiroAvailableCommandsUpdate', () => {
  const skill = {
    name: 'a-skill',
    description: 'does a thing',
    input: { hint: 'optional context' },
    _meta: { kiro: { type: 'skill' } },
  };
  const agent = { name: 'an-agent', _meta: { kiro: { type: 'custom-agent' } } };

  it('should return only skills as kind:skill entries', () => {
    const result = parseKiroAvailableCommandsUpdate([agent, skill]);

    expect(result).toEqual([
      expect.objectContaining({
        id: 'acp-skill:a-skill',
        kind: 'skill',
        name: 'a-skill',
        argumentHint: 'optional context',
      }),
    ]);
  });

  it('should return an empty list when only custom-agent entries are present', () => {
    expect(parseKiroAvailableCommandsUpdate([agent])).toEqual([]);
  });

  it('should return null when no entry carries _meta.kiro.type', () => {
    expect(parseKiroAvailableCommandsUpdate([{ name: 'plain' }])).toBeNull();
  });

  it('should return null when the payload is not an array', () => {
    expect(parseKiroAvailableCommandsUpdate(undefined)).toBeNull();
  });
});

function readFrames<P>(name: string): Array<{ method: string; params: P }> {
  const file = path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp', name);
  return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

// Frames cut from kiro-cli 3.10.2 (`--agent-engine v2` / `v3`), two short turns each.
describe('Kiro per-turn credit usage', () => {
  const v2Frames = readFrames<unknown>('credit-v2.jsonl');
  const v3Frames = readFrames<{ update: { _meta: { kiro: Record<string, unknown> } } }>('credit-v3.jsonl');

  it('should read the credits of a V3 turn_completion frame', () => {
    expect(parseKiroTurnCost(v3Frames[0].params.update)?.cost).toEqual({ amount: 0.05227422736318408, currency: 'credit' });
  });

  it('should ignore the cumulative V3 session_usage frame', () => {
    expect(parseKiroTurnCost(v3Frames[1].params.update)).toBeNull();
  });

  it('should ignore replayed V3 turn_completion frames', () => {
    const update = { sessionUpdate: 'session_info_update', _meta: { kiro: { ...v3Frames[0].params.update._meta.kiro, replay: true } } };

    expect(parseKiroTurnCost(update)).toBeNull();
  });

  it('should read the metering of a V2 metadata frame through the same parser', () => {
    const notification = kiroMetadataToTurnCompletionNotification(v2Frames[0].params);

    expect(parseKiroTurnCost(notification?.update)?.cost).toEqual({ amount: 0.12610639983416252, currency: 'credit' });
  });

  it('should sum several credit entries and skip other units', () => {
    const params = { sessionId: 's1', meteringUsage: [{ value: 0.5, unit: 'credit' }, { value: 0.25, unit: 'credit' }, { value: 9, unit: 'token' }] };

    expect(parseKiroTurnCost(kiroMetadataToTurnCompletionNotification(params)?.update)?.cost?.amount).toBe(0.75);
  });

  it('should ignore a V2 metadata frame without metering', () => {
    expect(kiroMetadataToTurnCompletionNotification({ sessionId: 's1', contextUsagePercentage: 4 })).toBeNull();
  });

  it('should ignore a zero-credit turn', () => {
    const params = { sessionId: 's1', meteringUsage: [{ value: 0, unit: 'credit' }] };

    expect(kiroMetadataToTurnCompletionNotification(params)).toBeNull();
  });
});
