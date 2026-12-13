// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/replay-v3.jsonl"]}
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPLoadSessionResponse, ACPSessionNotification } from '@/providers/acp';
import { KiroReplayCollector, loadKiroSessionReplay } from '@/providers/kiro/history/KiroReplayHistory';

const SESSION_ID = 'sess_00000000-0000-4000-8000-000000000000';

function readReplayFrames(): ACPSessionNotification[] {
  return fs.readFileSync(
    path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp/replay-v3.jsonl'),
    'utf8',
  ).split('\n').filter(Boolean).map(line => JSON.parse(line) as ACPSessionNotification);
}

function collect(frames: ACPSessionNotification[], sessionId = SESSION_ID) {
  const collector = new KiroReplayCollector(sessionId);
  for (const frame of frames) collector.accept(frame);
  return collector.build().messages;
}

describe('KiroReplayCollector', () => {
  it('should rebuild one user and one assistant message from the V3 replay', () => {
    const messages = collect(readReplayFrames());

    expect(messages.map(message => message.role)).toEqual(['user', 'assistant']);
  });

  it('should keep the user message text', () => {
    const [user] = collect(readReplayFrames());

    expect(user.content).toMatch(/^Spawn exactly one subagent/);
  });

  it('should keep the final assistant message and leave out the subagent output', () => {
    const [, assistant] = collect(readReplayFrames());

    expect(assistant.content).toMatch(/^done\n\nI issued the subagent call/);
  });

  it('should keep both thoughts and the tool calls in order', () => {
    const [, assistant] = collect(readReplayFrames());

    expect(assistant.contentBlocks?.map(block => block.type)).toEqual([
      'thinking', 'tool_use', 'tool_use', 'thinking', 'text',
    ]);
  });

  it('should complete the file write tool call with its result', () => {
    const [, assistant] = collect(readReplayFrames());

    expect(assistant.toolCalls?.map(call => call.status)).toEqual(['completed', 'completed']);
  });

  it('should use the id of the main-agent reply, the id session/fork accepts, as the assistant message id', () => {
    const [, assistant] = collect(readReplayFrames());

    expect(assistant.assistantMessageId).toBe('a6c21990-cd9a-4bbe-8d68-1444d35a2785-say');
  });

  it('should ignore frames that are not marked as replayed', () => {
    const live = readReplayFrames().map(frame => ({
      ...frame,
      update: { ...frame.update, _meta: undefined },
    })) as ACPSessionNotification[];

    expect(collect(live)).toEqual([]);
  });

  it('should ignore replay frames of another session', () => {
    expect(collect(readReplayFrames(), 'sess_other')).toEqual([]);
  });

  it('should close a replayed turn that has no turn_end frame', () => {
    const withoutTurnEnd = readReplayFrames().filter(
      frame => frame.update.sessionUpdate !== 'session_info_update',
    );

    expect(collect(withoutTurnEnd).map(message => message.role)).toEqual(['user', 'assistant']);
  });
});

describe('loadKiroSessionReplay', () => {
  it('should keep replay frames that arrive before the session/load response', async () => {
    const frames = readReplayFrames();
    let listener: ((notification: ACPSessionNotification) => void) | null = null;
    const connection = {
      loadSession: async (): Promise<ACPLoadSessionResponse> => {
        for (const frame of frames) listener?.(frame);
        return {} as ACPLoadSessionResponse;
      },
      onNotification: (next: (notification: ACPSessionNotification) => void) => {
        listener = next;
        return () => { listener = null; };
      },
    };

    const { history } = await loadKiroSessionReplay(connection, {
      cwd: '/workspace',
      mcpServers: [],
      sessionId: SESSION_ID,
    });

    expect(history.messages).toHaveLength(2);
  });

  it('should stop listening after the load settles', async () => {
    let listening = false;
    const connection = {
      loadSession: async (): Promise<ACPLoadSessionResponse> => ({} as ACPLoadSessionResponse),
      onNotification: () => {
        listening = true;
        return () => { listening = false; };
      },
    };

    await loadKiroSessionReplay(connection, { cwd: '/workspace', mcpServers: [], sessionId: SESSION_ID });

    expect(listening).toBe(false);
  });
});
