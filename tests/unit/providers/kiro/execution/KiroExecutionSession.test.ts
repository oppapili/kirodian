import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { getInstallationKey } from '@/core/device/InstallationKey';
import { JSONRPCErrorResponse } from '@/core/rpc/JSONRPCTransport';
import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeCreateOptions,
} from '@/providers/kiro/execution/KiroExecutionBackend';
import { KiroExecutionSession } from '@/providers/kiro/execution/KiroExecutionSession';
import { type KiroLoadedContextEvent, KiroLoadedContextStore } from '@/providers/kiro/runtime/KiroLoadedContext';

interface FakeNative extends KiroExecutionNativeConnection {
  readonly calls: string[];
  readonly prompts: string[];
  readonly options: KiroExecutionNativeCreateOptions;
}

/** Behaves like the real connection: every request after shutdown() fails like a closed pipe. */
function createFakeNative(
  options: KiroExecutionNativeCreateOptions,
  overrides: Partial<KiroExecutionNativeConnection> = {},
): FakeNative {
  const calls: string[] = [];
  const prompts: string[] = [];
  let closed = false;
  const live = <T>(name: string, value: T) => async (): Promise<T> => {
    calls.push(name);
    if (closed) throw new Error('JSON-RPC transport closed');
    return value;
  };
  return {
    calls,
    prompts,
    options,
    cancel: () => {},
    initialize: live('initialize', undefined),
    isAlive: () => !closed,
    listCommands: live('listCommands', []),
    loadSession: live('loadSession', {}),
    newSession: live('newSession', { sessionId: 'provider-session-1' }),
    onNotification: () => () => {},
    prompt: async (params: { prompt: Array<{ text?: string }> }) => {
      prompts.push(params.prompt.map(block => block.text ?? '').join(''));
      return live('prompt', { stopReason: 'end_turn' })();
    },
    setConfigOption: live('setConfigOption', {}),
    setMode: live('setMode', {}),
    setModel: live('setModel', {}),
    shutdown: async () => {
      calls.push('shutdown');
      closed = true;
    },
    ...overrides,
  } as unknown as FakeNative;
}

interface SessionSetup {
  engine?: 'v2' | 'v3';
  /** Modes a previous session persisted for this host (`agentModesByHost`). */
  knownModeIds?: string[];
  native?: (calls: string[]) => Partial<KiroExecutionNativeConnection>;
  resumeSeed?: { providerSessionId?: string; providerState?: Record<string, unknown> };
}

function createSession(setup: SessionSetup = {}) {
  const natives: FakeNative[] = [];
  const calls: string[] = [];
  const host = {
    clientVersion: '0.0.0-test',
    config: {
      acpEngine: setup.engine ?? 'v2',
      enabled: true,
      ...(setup.knownModeIds
        ? {
          agentModesByHost: {
            [getInstallationKey()]: {
              currentModeId: null,
              modes: setup.knownModeIds.map(id => ({ id, name: id })),
            },
          },
        }
        : {}),
    },
    environmentText: '',
    locale: 'en',
    resolveCliPath: async () => 'kiro-cli-that-does-not-exist',
    selection: { referencedModelIds: [] },
  };
  const session = new KiroExecutionSession(
    host as never,
    {
      interactionPort: {} as never,
      lifecycle: 'persistent',
      nativePersistence: 'enabled',
      ...(setup.resumeSeed ? { resumeSeed: setup.resumeSeed } : {}),
      workingDirectory: '/tmp/kirodian-test-vault',
    } as never,
    {
      nativeFactory: {
        create: options => {
          const native = createFakeNative(options, setup.native?.(calls));
          natives.push(native);
          return native;
        },
      },
    },
  );
  return { calls, natives, session };
}

function request(options: {
  instructions?: string;
  model?: string;
  permissionMode: 'accept-edits' | 'normal' | 'plan' | 'yolo';
  toolPolicy?: 'passive';
}) {
  return {
    configuration: {
      ...(options.model ? { model: options.model } : {}),
      permissionMode: options.permissionMode,
      systemInstructions: { instructions: options.instructions ?? '', kind: 'main-agent' },
    },
    input: [{ text: 'hello', type: 'text' }],
    signal: new AbortController().signal,
    toolPolicy: { kind: options.toolPolicy ?? 'provider-default' },
  } as never;
}

async function runTurn(session: KiroExecutionSession, req: unknown) {
  const run = session.execute(req as never);
  const types: string[] = [];
  let message: string | undefined;
  for await (const event of run.events) {
    types.push(event.type);
    if (event.type === 'execution_error') message = event.message;
  }
  return { message, terminal: types[types.length - 1] };
}

describe('KiroExecutionSession turn after a session configuration change', () => {
  it('should complete the turn after the YOLO toggle changes between turns', async () => {
    const { session } = createSession();
    await runTurn(session, request({ permissionMode: 'normal' }));

    const second = await runTurn(session, request({ permissionMode: 'yolo' }));

    expect(second).toEqual({ message: undefined, terminal: 'turn_completed' });
    await session.dispose();
  });

  it('should not restart the native process when only the YOLO toggle changes', async () => {
    const { natives, session } = createSession();
    await runTurn(session, request({ permissionMode: 'normal' }));
    await runTurn(session, request({ permissionMode: 'yolo' }));

    expect(natives).toHaveLength(1);
    await session.dispose();
  });

  it('should not restart the native process when the instructions change', async () => {
    const { natives, session } = createSession();
    await runTurn(session, request({ instructions: 'first', permissionMode: 'normal' }));
    await runTurn(session, request({ instructions: 'second', permissionMode: 'normal' }));

    expect(natives).toHaveLength(1);
    await session.dispose();
  });
});

describe.each(['v2', 'v3'] as const)('KiroExecutionSession instructions tail on %s', engine => {
  const tail = (text: string) => `\n\n<kirodian_instructions>\n${text}\n</kirodian_instructions>`;

  it('should append the instructions to the end of the first prompt', async () => {
    const { natives, session } = createSession({ engine });

    await runTurn(session, request({ instructions: 'Use wikilinks.', permissionMode: 'normal' }));

    expect(natives[0].prompts[0]).toBe(`hello${tail('Use wikilinks.')}`);
    await session.dispose();
  });

  it('should not append the instructions to the second prompt', async () => {
    const { natives, session } = createSession({ engine });
    await runTurn(session, request({ instructions: 'Use wikilinks.', permissionMode: 'normal' }));

    await runTurn(session, request({ instructions: 'Use wikilinks.', permissionMode: 'normal' }));

    expect(natives[0].prompts[1]).toBe('hello');
    await session.dispose();
  });

  it('should not append the instructions when the conversation is resumed with session/load', async () => {
    const { natives, session } = createSession({
      engine,
      resumeSeed: { providerSessionId: 'provider-session-1', providerState: { engine } },
    });

    await runTurn(session, request({ instructions: 'Use wikilinks.', permissionMode: 'normal' }));

    expect(natives[0].prompts[0]).toBe('hello');
    await session.dispose();
  });

  it('should append the no-tools rule to a passive request', async () => {
    const { natives, session } = createSession({ engine });

    await runTurn(session, request({ instructions: 'Title it.', permissionMode: 'normal', toolPolicy: 'passive' }));

    expect(natives[0].prompts[0]).toContain('Title it.\n\nDo not use any tools for this request.');
    await session.dispose();
  });

  it('should keep the tail last and not repeat the user text on a history replay turn', async () => {
    const { natives, session } = createSession({ engine });
    const req = request({ instructions: 'Use wikilinks.', permissionMode: 'normal' }) as { conversationHistory?: unknown };
    req.conversationHistory = [
      { content: 'hello', id: 'u1', role: 'user', timestamp: 1 },
      { content: 'hi', id: 'a1', role: 'assistant', timestamp: 2 },
    ];

    await runTurn(session, req);

    expect(natives[0].prompts[0].endsWith(tail('Use wikilinks.'))).toBe(true);
    await session.dispose();
  });

  it('should append nothing when there are no instructions', async () => {
    const { natives, session } = createSession({ engine });

    await runTurn(session, request({ permissionMode: 'normal' }));

    expect(natives[0].prompts[0]).toBe('hello');
    await session.dispose();
  });
});

describe('KiroExecutionSession loaded context', () => {
  const failedServers: KiroLoadedContextEvent = {
    kind: 'mcp',
    servers: [{ errorMessage: 'spawn missing ENOENT', name: 'broken', status: 'failed', toolNames: [] }],
    sessionId: 'provider-session-1',
  };

  function createContextSession(store: KiroLoadedContextStore) {
    let listener: ((event: KiroLoadedContextEvent) => void) | undefined;
    const session = new KiroExecutionSession(
      {
        clientVersion: '0.0.0-test',
        config: { acpEngine: 'v2', enabled: true },
        environmentText: '',
        locale: 'en',
        resolveCliPath: async () => 'kiro-cli-that-does-not-exist',
        selection: { referencedModelIds: [] },
      } as never,
      {
        interactionPort: {} as never,
        lifecycle: 'persistent',
        nativePersistence: 'enabled',
        workingDirectory: '/tmp/kirodian-test-vault',
      } as never,
      {
        loadedContextStore: store,
        nativeFactory: {
          create: options => createFakeNative(options, {
            newSession: async () => {
              // Kiro pushes the MCP snapshots while the session is being created.
              listener?.(failedServers);
              listener?.(failedServers);
              return { sessionId: 'provider-session-1' };
            },
            onLoadedContext: next => {
              listener = next;
              return () => { listener = undefined; };
            },
          }),
        },
      },
    );
    return session;
  }

  it('should store the pushed MCP snapshot for the settings view', async () => {
    const store = new KiroLoadedContextStore();
    const session = createContextSession(store);
    await runTurn(session, request({ permissionMode: 'normal' }));

    expect(store.latest()?.mcpServers.map(server => server.name)).toEqual(['broken']);
    await session.dispose();
  });

  it('should warn once in the turn when an MCP server fails', async () => {
    const session = createContextSession(new KiroLoadedContextStore());
    const run = session.execute(request({ permissionMode: 'normal' }));
    const notices: string[] = [];
    for await (const event of run.events) {
      if (event.type === 'notice') notices.push(event.message);
    }

    expect(notices.filter(message => message.includes('broken'))).toHaveLength(1);
    await session.dispose();
  });
});

const V3_FORK_INITIALIZE = {
  agentCapabilities: {
    _meta: { kiro: { checkpoints: true } },
    sessionCapabilities: { fork: { _meta: { kiro: { messageId: true } } } },
  },
  protocolVersion: 1,
};

const PENDING_FORK = {
  providerState: { engine: 'v3', forkSource: { resumeAt: 'reply-1-say', sessionId: 'parent-session' } },
};

describe('KiroExecutionSession fork of a V3 conversation', () => {
  function forkSetup(overrides: Partial<KiroExecutionNativeConnection> = {}): SessionSetup {
    return {
      engine: 'v3',
      native: calls => ({
        forkSession: async request => {
          calls.push(`fork:${request.sessionId}:${JSON.stringify(request._meta)}`);
          return { sessionId: 'child-session' };
        },
        initialize: async () => V3_FORK_INITIALIZE,
        loadSession: async request => {
          calls.push(`load:${request.sessionId}`);
          return {};
        },
        ...overrides,
      }) as Partial<KiroExecutionNativeConnection>,
      resumeSeed: PENDING_FORK,
    };
  }

  it('should fork the parent at the message and load the child instead of creating a session', async () => {
    const { calls, session } = createSession(forkSetup());

    await runTurn(session, request({ permissionMode: 'normal' }));

    expect(calls).toEqual([
      'fork:parent-session:{"kiro":{"messageId":"reply-1-say"}}',
      'load:child-session',
    ]);
    await session.dispose();
  });

  it('should prompt the child session after the fork', async () => {
    const prompted: string[] = [];
    const { natives, session } = createSession(forkSetup({
      prompt: async request => {
        prompted.push(request.sessionId);
        return { stopReason: 'end_turn' };
      },
    }));

    await runTurn(session, request({ permissionMode: 'normal' }));

    expect({ child: session.getSnapshot().providerSessionId, natives: natives.length, prompted })
      .toEqual({ child: 'child-session', natives: 1, prompted: ['child-session'] });
    await session.dispose();
  });

  it('should fail with the V3-only message when initialize did not advertise fork', async () => {
    const { session } = createSession(forkSetup({
      initialize: async () => ({ agentCapabilities: { _meta: { kiro: {} } }, protocolVersion: 1 }),
    }));

    const result = await runTurn(session, request({ permissionMode: 'normal' }));

    expect(result.message).toBe('Fork needs the V3 engine');
    await session.dispose();
  });

  it('should refuse to fork a V3 session when the V2 engine is launched', async () => {
    const { session } = createSession({
      ...forkSetup({ initialize: async () => ({ protocolVersion: 1 }) }),
      engine: 'v2',
    });

    const result = await runTurn(session, request({ permissionMode: 'normal' }));

    expect(result.message).toMatch(/created by the V3 engine/);
    await session.dispose();
  });

  it('should explain an empty parent instead of showing a bare internal error', async () => {
    const { session } = createSession(forkSetup({
      forkSession: async () => {
        throw new JSONRPCErrorResponse('session/fork', -32603, 'Internal error', {
          details: 'No effective messages to fork from',
        });
      },
    }));

    const result = await runTurn(session, request({ permissionMode: 'normal' }));

    expect(result.message).toBe('This conversation has no reply to fork from yet');
    await session.dispose();
  });

  it('should complete a turn with the id of the first main-agent reply so the reply can be forked', async () => {
    let listener: Parameters<KiroExecutionNativeConnection['onNotification']>[0] = () => {};
    const { session } = createSession({
      engine: 'v3',
      native: () => ({
        initialize: async () => V3_FORK_INITIALIZE,
        onNotification: next => {
          listener = next;
          return () => {};
        },
        prompt: async request => {
          const chunk = (replayId: string, subtask?: string) => ({
            sessionId: request.sessionId,
            update: {
              _meta: { kiro: { replayId, ...(subtask ? { agentSubtaskId: subtask } : {}) } },
              content: { text: 'hi', type: 'text' },
              sessionUpdate: 'agent_message_chunk',
            },
          }) as never;
          listener(chunk('subagent-say', 'task-1'), 'standard');
          listener(chunk('reply-1-say'), 'standard');
          listener(chunk('reply-2-say'), 'standard');
          return { stopReason: 'end_turn' };
        },
      }) as Partial<KiroExecutionNativeConnection>,
    });

    const run = session.execute(request({ permissionMode: 'normal' }));
    const completed: Array<{ nativeAssistantId?: string }> = [];
    for await (const event of run.events) {
      if (event.type === 'turn_completed') completed.push(event);
    }

    expect(completed.map(event => event.nativeAssistantId)).toEqual(['reply-1-say']);
    await session.dispose();
  });
});

const V3_INITIALIZE = { agentCapabilities: { _meta: { kiro: {} } }, protocolVersion: 1 };

describe('KiroExecutionSession Accept file changes preset', () => {
  function presetSetup(engine: 'v2' | 'v3', metas: Array<Record<string, unknown> | null | undefined>): SessionSetup {
    return {
      engine,
      native: () => ({
        initialize: async () => (engine === 'v3' ? V3_INITIALIZE : undefined),
        loadSession: async request => {
          metas.push(request._meta);
          return {};
        },
        newSession: async request => {
          metas.push(request._meta);
          return { sessionId: 'provider-session-1' };
        },
      }) as Partial<KiroExecutionNativeConnection>,
    };
  }

  it('should request the edit-workspace preset for a new V3 session', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(presetSetup('v3', metas));

    await runTurn(session, request({ permissionMode: 'accept-edits' }));

    expect((metas[0]?.kiro as { policyPreset?: string[] }).policyPreset).toEqual(['edit-workspace']);
    await session.dispose();
  });

  it('should not request a preset in Safe mode', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(presetSetup('v3', metas));

    await runTurn(session, request({ permissionMode: 'normal' }));

    expect(metas[0]?.kiro).toBeUndefined();
    await session.dispose();
  });

  it('should not send a preset to a V2 session', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(presetSetup('v2', metas));

    await runTurn(session, request({ permissionMode: 'accept-edits' }));

    expect(metas[0]?.kiro).toBeUndefined();
    await session.dispose();
  });

  it('should restart the native process when the mode changes to Accept file changes', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { natives, session } = createSession(presetSetup('v3', metas));
    await runTurn(session, request({ permissionMode: 'normal' }));
    await runTurn(session, request({ permissionMode: 'accept-edits' }));

    expect(natives).toHaveLength(2);
    await session.dispose();
  });

  it('should send the preset again when the restarted session is loaded', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(presetSetup('v3', metas));
    await runTurn(session, request({ permissionMode: 'normal' }));
    await runTurn(session, request({ permissionMode: 'accept-edits' }));

    expect((metas[1]?.kiro as { policyPreset?: string[] }).policyPreset).toEqual(['edit-workspace']);
    await session.dispose();
  });
});

describe('KiroExecutionSession initial mode of a new session', () => {
  function modeSetup(setup: SessionSetup, metas: Array<Record<string, unknown> | null | undefined>): SessionSetup {
    return {
      ...setup,
      native: () => ({
        initialize: async () => (setup.engine === 'v3' ? V3_INITIALIZE : undefined),
        loadSession: async request => {
          metas.push(request._meta);
          return {};
        },
        newSession: async request => {
          metas.push(request._meta);
          return { sessionId: 'provider-session-1' };
        },
      }) as Partial<KiroExecutionNativeConnection>,
    };
  }

  it('should pass only the known mode in _meta.kiro to a new V3 session', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(modeSetup({ engine: 'v3', knownModeIds: ['vibe', 'plan'] }, metas));

    await runTurn(session, request({ model: 'kiro/claude-sonnet-5.5', permissionMode: 'plan' }));

    expect(metas[0]?.kiro).toEqual({ modeId: 'plan' });
    await session.dispose();
  });

  it('should not pass a mode that no earlier session confirmed', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(modeSetup({ engine: 'v3', knownModeIds: ['vibe'] }, metas));

    await runTurn(session, request({ permissionMode: 'plan' }));

    expect(metas[0]).not.toHaveProperty('kiro');
    await session.dispose();
  });

  it('should not pass a mode when nothing was persisted yet', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(modeSetup({ engine: 'v3' }, metas));

    await runTurn(session, request({ permissionMode: 'plan' }));

    expect(metas[0]).not.toHaveProperty('kiro');
    await session.dispose();
  });

  it('should not pass a mode to a V2 session', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(modeSetup({ engine: 'v2', knownModeIds: ['kiro_default', 'kiro_planner'] }, metas));

    await runTurn(session, request({ permissionMode: 'plan' }));

    expect(metas[0]).not.toHaveProperty('kiro');
    await session.dispose();
  });

  it('should not pass a mode to session/load', async () => {
    const metas: Array<Record<string, unknown> | null | undefined> = [];
    const { session } = createSession(modeSetup({
      engine: 'v3',
      knownModeIds: ['vibe', 'plan'],
      resumeSeed: { providerSessionId: 'saved-session', providerState: { engine: 'v3' } },
    }, metas));

    await runTurn(session, request({ permissionMode: 'plan' }));

    expect(metas[0]).not.toHaveProperty('kiro');
    await session.dispose();
  });
});

describe('KiroExecutionSession model selection by engine', () => {
  const MODEL_OPTION = {
    currentValue: 'auto',
    id: 'model',
    name: 'Model',
    options: [{ name: 'Auto', value: 'auto' }, { name: 'Sonnet', value: 'claude-sonnet-5.5' }],
    type: 'select',
  };
  const MODE_OPTION = {
    currentValue: 'vibe',
    id: 'mode',
    name: 'Mode',
    options: [{ name: 'Default', value: 'vibe' }],
    type: 'select',
  };

  function modelSetup(engine: 'v2' | 'v3', newSessionResponse: Record<string, unknown>): SessionSetup {
    return {
      engine,
      native: calls => ({
        initialize: async () => (engine === 'v3' ? V3_INITIALIZE : undefined),
        newSession: async () => ({ sessionId: 'provider-session-1', ...newSessionResponse }),
        setConfigOption: async () => {
          calls.push('setConfigOption');
          return { configOptions: [MODEL_OPTION, MODE_OPTION] };
        },
        setModel: async () => {
          calls.push('setModel');
          return {};
        },
      }) as Partial<KiroExecutionNativeConnection>,
    };
  }

  async function sentMethods(setup: SessionSetup) {
    const { calls, session } = createSession(setup);
    const run = session.execute(request({ model: 'kiro/claude-sonnet-5.5', permissionMode: 'normal' }));
    const notices: string[] = [];
    for await (const event of run.events) {
      if (event.type === 'notice') notices.push(event.message);
    }
    await session.dispose();
    return { calls, notices };
  }

  it('should send set_config_option for a V3 session that lists a model option', async () => {
    const { calls } = await sentMethods(modelSetup('v3', { configOptions: [MODEL_OPTION, MODE_OPTION] }));

    expect(calls).toEqual(['setConfigOption']);
  });

  it('should not send set_model when a V3 session response has no model option', async () => {
    const { calls } = await sentMethods(modelSetup('v3', { configOptions: [MODE_OPTION] }));

    expect(calls).not.toContain('setModel');
  });

  it('should not send set_model when a V3 session response has no configOptions', async () => {
    const { calls } = await sentMethods(modelSetup('v3', {}));

    expect(calls).not.toContain('setModel');
  });

  it('should tell the user the model was not sent when a V3 session lists no model option', async () => {
    const { notices } = await sentMethods(modelSetup('v3', { configOptions: [MODE_OPTION] }));

    expect(notices.filter(message => message.includes('model setting'))).toHaveLength(1);
  });

  it('should keep sending set_model to a V2 session', async () => {
    const { calls } = await sentMethods(modelSetup('v2', { models: { availableModels: [], currentModelId: 'auto' } }));

    expect(calls).toEqual(['setModel']);
  });
});

describe('KiroExecutionSession rewind of a V3 conversation', () => {
  const USER = 'user-1';
  let directory: string;
  let note: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'kiro-rewind-'));
    note = join(directory, 'vault-note.md');
    await mkdir(join(directory, 'snapshots', 'after'), { recursive: true });
    await writeFile(join(directory, 'snapshots', 'after', 'vault-note.md'), 'written by Kiro');
    await writeFile(note, 'written by Kiro');
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /** A V3 session whose first turn made Kiro write `note`, as kiro-cli 3.13.0 reports it. */
  async function sessionAfterOneEditingTurn(
    overrides: Partial<KiroExecutionNativeConnection> = {},
    update: Record<string, unknown> | null = null,
  ) {
    let listener: Parameters<KiroExecutionNativeConnection['onNotification']>[0] = () => {};
    const callExtension = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => ({
      affectedFiles: [note],
      success: true,
      totalFiles: 1,
    }));
    const { session } = createSession({
      engine: 'v3',
      native: () => ({
        callExtension,
        initialize: async () => V3_FORK_INITIALIZE,
        onNotification: next => {
          listener = next;
          return () => {};
        },
        prompt: async request => {
          listener({
            sessionId: request.sessionId,
            update: update ?? {
              _meta: {
                kiro: {
                  checkpoint: {
                    local: pathToFileURL(note).href,
                    modified: `kiro-snapshot-v2://${request.sessionId}:after/?${encodeURIComponent('originalPath=vault-note.md')}`,
                  },
                },
              },
              sessionUpdate: 'tool_call_update',
              status: 'completed',
              toolCallId: 'tool-1',
            },
          } as never, 'standard');
          return { stopReason: 'end_turn', userMessageId: USER };
        },
        ...overrides,
      }) as Partial<KiroExecutionNativeConnection>,
      resumeSeed: { providerState: { engine: 'v3', sessionDirectory: directory } },
    });
    await runTurn(session, request({ permissionMode: 'normal' }));
    return { callExtension, session };
  }

  const rewind = (session: KiroExecutionSession) => session.rewind(USER, undefined, 'code-and-conversation');

  it('should restore through the native checkpoint method when the file is as Kiro left it', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();

    const result = await rewind(session);

    expect({ call: callExtension.mock.calls[0], result: [result.canRewind, result.filesChanged] }).toEqual({
      call: ['_kiro/checkpoint/revertMultiple', { messageId: USER, sessionId: 'provider-session-1' }],
      result: [true, [note]],
    });
    await session.dispose();
  });

  it('should preview the files without restoring anything', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();

    const preview = await session.previewRewind(USER, undefined, 'code-and-conversation');

    expect({ preview, called: callExtension.mock.calls.length })
      .toEqual({ called: 0, preview: { canRewind: true, filesChanged: [note] } });
    await session.dispose();
  });

  it('should stop and name the file when the user edited it, without calling Kiro', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();
    await writeFile(note, 'my own edit');

    const result = await rewind(session);

    expect({ ok: result.canRewind, names: result.error?.includes(note), called: callExtension.mock.calls.length })
      .toEqual({ called: 0, names: true, ok: false });
    await session.dispose();
  });

  it('should stop when the user edits the file after the preview, before Kiro is called', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();
    await session.previewRewind(USER, undefined, 'code-and-conversation');
    await writeFile(note, 'edited while the dialog was open');

    const result = await rewind(session);

    expect({ ok: result.canRewind, called: callExtension.mock.calls.length }).toEqual({ called: 0, ok: false });
    await session.dispose();
  });

  it('should stop for a prompt it has no record of', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();

    const result = await session.rewind('unknown-prompt', undefined, 'code-and-conversation');

    expect({ ok: result.canRewind, called: callExtension.mock.calls.length }).toEqual({ called: 0, ok: false });
    await session.dispose();
  });

  it('should stop when the turn changed files in a way it cannot verify', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn({}, {
      _meta: { kiro: { checkpoint: { fileChanges: [{ file: 'x.md' }] } } },
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'tool-1',
    });

    const result = await rewind(session);

    expect({ ok: result.canRewind, called: callExtension.mock.calls.length }).toEqual({ called: 0, ok: false });
    await session.dispose();
  });

  it('should report that the restore failed and keep the records when Kiro rejects the method', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();
    callExtension.mockRejectedValueOnce(new Error('Method not found'));

    const failed = await rewind(session);
    const retried = await rewind(session);

    expect({ failed: [failed.canRewind, failed.error], retried: retried.canRewind })
      .toEqual({ failed: [false, expect.stringContaining('Method not found')], retried: true });
    await session.dispose();
  });

  it('should not rewind when Kiro answers without confirming success', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();
    callExtension.mockResolvedValueOnce({ success: false });

    expect((await rewind(session)).canRewind).toBe(false);
    await session.dispose();
  });

  it('should forget the rewound prompt so it cannot be rewound twice', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();
    await rewind(session);

    const again = await rewind(session);

    expect({ ok: again.canRewind, called: callExtension.mock.calls.length }).toEqual({ called: 1, ok: false });
    await session.dispose();
  });

  it('should refuse a conversation-only rewind', async () => {
    const { callExtension, session } = await sessionAfterOneEditingTurn();

    const result = await session.rewind(USER, undefined, 'conversation');

    expect({ ok: result.canRewind, called: callExtension.mock.calls.length }).toEqual({ called: 0, ok: false });
    await session.dispose();
  });

  it('should persist the records with the session snapshot', async () => {
    const { session } = await sessionAfterOneEditingTurn();

    expect(session.getSnapshot().providerState?.checkpoints).toMatchObject({
      sessionId: 'provider-session-1',
      turns: [{ userMessageId: USER }],
    });
    await session.dispose();
  });
});
