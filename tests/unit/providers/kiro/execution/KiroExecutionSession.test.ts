import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeCreateOptions,
} from '@/providers/kiro/execution/KiroExecutionBackend';
import { KiroExecutionSession } from '@/providers/kiro/execution/KiroExecutionSession';

interface FakeNative extends KiroExecutionNativeConnection {
  readonly calls: string[];
  readonly prompts: string[];
  readonly options: KiroExecutionNativeCreateOptions;
}

/** Behaves like the real connection: every request after shutdown() fails like a closed pipe. */
function createFakeNative(options: KiroExecutionNativeCreateOptions): FakeNative {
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
  } as unknown as FakeNative;
}

function createSession(options: { engine?: 'v2' | 'v3'; resumeSeed?: unknown } = {}) {
  const natives: FakeNative[] = [];
  const host = {
    clientVersion: '0.0.0-test',
    config: { acpEngine: options.engine ?? 'v2', enabled: true },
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
      ...(options.resumeSeed ? { resumeSeed: options.resumeSeed } : {}),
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

function request(options: {
  instructions?: string;
  permissionMode: 'normal' | 'yolo';
  toolPolicy?: 'passive';
}) {
  return {
    configuration: {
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
