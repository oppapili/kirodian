import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeCreateOptions,
} from '@/providers/kiro/execution/KiroExecutionBackend';
import { KiroExecutionSession } from '@/providers/kiro/execution/KiroExecutionSession';
import { type KiroLoadedContextEvent, KiroLoadedContextStore } from '@/providers/kiro/runtime/KiroLoadedContext';

interface FakeNative extends KiroExecutionNativeConnection {
  readonly calls: string[];
  readonly options: KiroExecutionNativeCreateOptions;
}

/** Behaves like the real connection: every request after shutdown() fails like a closed pipe. */
function createFakeNative(
  options: KiroExecutionNativeCreateOptions,
  extra: Partial<KiroExecutionNativeConnection> = {},
): FakeNative {
  const calls: string[] = [];
  let closed = false;
  const live = <T>(name: string, value: T) => async (): Promise<T> => {
    calls.push(name);
    if (closed) throw new Error('JSON-RPC transport closed');
    return value;
  };
  return {
    calls,
    options,
    cancel: () => {},
    initialize: live('initialize', undefined),
    isAlive: () => !closed,
    listCommands: live('listCommands', []),
    loadSession: live('loadSession', {}),
    newSession: live('newSession', { sessionId: 'provider-session-1' }),
    onNotification: () => () => {},
    prompt: live('prompt', { stopReason: 'end_turn' }),
    setConfigOption: live('setConfigOption', {}),
    setMode: live('setMode', {}),
    setModel: live('setModel', {}),
    shutdown: async () => {
      calls.push('shutdown');
      closed = true;
    },
    ...extra,
  } as unknown as FakeNative;
}

function createSession() {
  const natives: FakeNative[] = [];
  const host = {
    clientVersion: '0.0.0-test',
    config: { acpEngine: 'v2', enabled: true },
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
      workingDirectory: '/tmp/kirodian-test-vault',
    } as never,
    {
      nativeFactory: {
        create: options => {
          const native = createFakeNative(options);
          natives.push(native);
          return native;
        },
      },
    },
  );
  return { natives, session };
}

function request(options: { instructions?: string; permissionMode: 'normal' | 'yolo' }) {
  return {
    configuration: {
      permissionMode: options.permissionMode,
      systemInstructions: { instructions: options.instructions ?? '', kind: 'main-agent' },
    },
    input: [{ text: 'hello', type: 'text' }],
    signal: new AbortController().signal,
    toolPolicy: { kind: 'provider-default' },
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

  it('should send the second turn to the restarted process when the system prompt changes', async () => {
    const { natives, session } = createSession();
    await runTurn(session, request({ instructions: 'first', permissionMode: 'normal' }));

    const second = await runTurn(session, request({ instructions: 'second', permissionMode: 'normal' }));

    expect(second).toEqual({ message: undefined, terminal: 'turn_completed' });
    expect(natives[1].calls).toContain('prompt');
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
