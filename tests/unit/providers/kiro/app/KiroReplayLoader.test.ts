import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPSessionNotification } from '@/providers/acp';
import { createKiroReplayLoader } from '@/providers/kiro/app/KiroReplayLoader';
import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeCreateOptions,
} from '@/providers/kiro/execution/KiroExecutionBackend';

import { runtimeHostFor } from '../../../../helpers/providerRuntimeHost';

const SESSION_ID = 'sess_00000000-0000-4000-8000-000000000000';

function readReplayFrames(): ACPSessionNotification[] {
  return fs.readFileSync(
    path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp/replay-v3.jsonl'),
    'utf8',
  ).split('\n').filter(Boolean).map(line => JSON.parse(line) as ACPSessionNotification);
}

function createLoader(options: { loadFails?: boolean } = {}) {
  const created: KiroExecutionNativeCreateOptions[] = [];
  const calls: string[] = [];
  const host = runtimeHostFor({ settings: {} }, 'kiro');
  const loader = createKiroReplayLoader(host, {
    create: (createOptions) => {
      created.push(createOptions);
      const listeners = new Set<(notification: ACPSessionNotification) => void>();
      return {
        initialize: async () => { calls.push('initialize'); },
        loadSession: async (request: { cwd: string; sessionId: string }) => {
          calls.push(`loadSession:${request.cwd}`);
          if (options.loadFails) throw new Error('Session not found');
          for (const frame of readReplayFrames()) listeners.forEach(listener => listener(frame));
          return { sessionId: request.sessionId };
        },
        onNotification: (listener: (notification: ACPSessionNotification) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        shutdown: async () => { calls.push('shutdown'); },
      } as unknown as KiroExecutionNativeConnection;
    },
  }, async () => ({ args: ['acp', '--agent-engine', 'v3'], engineFlagSupported: true }));
  return { calls, created, loader };
}

describe('createKiroReplayLoader', () => {
  it('should rebuild the conversation from the session/load replay', async () => {
    const { loader } = createLoader();

    const history = await loader(SESSION_ID, '/vault');

    expect(history.messages.map(message => message.role)).toEqual(['user', 'assistant']);
  });

  it('should load the session in the vault directory after initializing', async () => {
    const { calls, loader } = createLoader();

    await loader(SESSION_ID, '/vault');

    expect(calls).toEqual(['initialize', 'loadSession:/vault', 'shutdown']);
  });

  it('should launch the V3 engine whatever engine the setting selects', async () => {
    const { created, loader } = createLoader();

    await loader(SESSION_ID, '/vault');

    expect(created[0].args).toEqual(['acp', '--agent-engine', 'v3']);
  });

  it('should shut the process down when session/load fails', async () => {
    const { calls, loader } = createLoader({ loadFails: true });

    await expect(loader(SESSION_ID, '/vault')).rejects.toThrow('Session not found');
    expect(calls.at(-1)).toBe('shutdown');
  });
});
