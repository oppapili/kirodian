import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';

vi.mock('cross-spawn', () => ({ default: vi.fn() }));

import spawn from 'cross-spawn';

import { ACPJSONRPCTransport } from '@/providers/acp';
import { KiroExecutionNativeConnectionImpl } from '@/providers/kiro/execution/KiroExecutionNativeConnection';

function createNativeProcess() {
  const proc = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    killed: false,
    pid: 4321,
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: () => {
      proc.exitCode = 0;
      proc.killed = true;
      proc.emit('exit', 0, null);
      return true;
    },
  });
  vi.mocked(spawn).mockReturnValue(proc as unknown as ChildProcessWithoutNullStreams);
  return proc;
}

// The `_kiro.dev/commands/available` payload Kiro actually pushes after
// `session/new`: a `commands` array of built-in slash commands and a `prompts`
// array of agent skills tagged `serverName: "skill:config"`.
const COMMANDS_AVAILABLE_PAYLOAD = {
  sessionId: 'session-kiro',
  commands: [
    { name: '/agent', description: 'Select or list available agents' },
    { name: '/model' },
  ],
  prompts: [
    {
      name: 'hello-skill',
      description: 'A test skill that greets you',
      arguments: [],
      serverName: 'skill:config',
    },
  ],
};

function tick(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

describe('KiroExecutionNativeConnection listCommands', () => {
  let transport: ACPJSONRPCTransport;
  let connection: KiroExecutionNativeConnectionImpl;

  function connect(commandsAvailableTimeoutMs?: number): KiroExecutionNativeConnectionImpl {
    return new KiroExecutionNativeConnectionImpl({
      args: ['acp'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    }, commandsAvailableTimeoutMs);
  }

  beforeEach(() => {
    const proc = createNativeProcess();
    transport = new ACPJSONRPCTransport({ input: proc.stdin, output: proc.stdout });
    transport.onRequest('initialize', () => ({ protocolVersion: 1 }));
    transport.start();
    connection = connect();
  });

  afterEach(async () => {
    await connection.shutdown();
    transport.dispose();
  });

  it('establishes a session and returns commands + skills after the commands/available push', async () => {
    let newSessionParams: unknown;
    transport.onRequest('session/new', params => {
      newSessionParams = params;
      // Emulate Kiro: the catalog is pushed only after the session is created.
      queueMicrotask(() => {
        transport.notify('_kiro.dev/commands/available', COMMANDS_AVAILABLE_PAYLOAD);
      });
      return { sessionId: 'session-kiro' };
    });

    await connection.initialize();
    const commands = await connection.listCommands('/vault');

    // The probe query must open a session — this is the fix: the previous
    // implementation returned the empty seed without ever calling session/new,
    // so the catalog push never fired and the dropdown stayed empty.
    expect(newSessionParams).toEqual({ cwd: '/vault', mcpServers: [] });

    expect(commands.map(command => command.name)).toEqual(['agent', 'model', 'hello-skill']);
    const skill = commands.find(command => command.name === 'hello-skill');
    expect(skill).toMatchObject({ kind: 'skill', id: 'acp-skill:hello-skill' });
    // Built-in commands come through `normalizeACPAvailableCommands`, which does
    // not tag a `kind`; the catalog treats any non-`skill` entry as a command.
    const builtIn = commands.find(command => command.name === 'agent');
    expect(builtIn?.kind).not.toBe('skill');
    expect(builtIn).toMatchObject({ id: 'acp:agent' });
  });

  it('resolves with the current catalog when no push arrives before the timeout', async () => {
    await connection.shutdown();
    connection = connect(20);
    transport.onRequest('session/new', () => ({ sessionId: 'session-kiro' }));
    await connection.initialize();

    // No `_kiro.dev/commands/available` push is ever emitted, so the wait falls
    // back to the (empty) seed catalog once the short timeout elapses instead of
    // hanging the probe forever.
    await expect(connection.listCommands('/vault')).resolves.toEqual([]);
  });

  it('rejects with an abort error when the caller signal aborts during the wait', async () => {
    const controller = new AbortController();
    transport.onRequest('session/new', () => {
      // Session opens, but the catalog push never arrives; the caller aborts.
      queueMicrotask(() => controller.abort());
      return { sessionId: 'session-kiro' };
    });

    await connection.initialize();

    // toAbortError preserves the signal's own AbortError, so the message is the
    // runtime's standard abort text rather than the fallback — what matters is
    // the wait rejects (an aborted probe surfaces an abort) rather than resolving.
    await expect(connection.listCommands('/vault', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('rejects immediately when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let newSessionCalled = false;
    transport.onRequest('session/new', () => {
      newSessionCalled = true;
      return { sessionId: 'session-kiro' };
    });

    await connection.initialize();

    await expect(connection.listCommands('/vault', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await tick();
    // A pre-aborted caller must not even open a session.
    expect(newSessionCalled).toBe(false);
  });
});

function readFrames(name: string): Array<{ method: string; params: unknown }> {
  const file = path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp', name);
  return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
}

// Frames cut from kiro-cli 3.1.0 (`--agent-engine v2` / `v3`) `session/new` logs,
// names sanitized. V3 sends 18 agents, 18 agents, then 18 agents + 12 skills.
describe('KiroExecutionNativeConnection listCommands with recorded frames', () => {
  const v2Frames = readFrames('commands-v2.jsonl');
  const v3Frames = readFrames('commands-v3.jsonl');
  let transport: ACPJSONRPCTransport;
  let connection: KiroExecutionNativeConnectionImpl;

  function connect(timeoutMs?: number): KiroExecutionNativeConnectionImpl {
    return new KiroExecutionNativeConnectionImpl({
      args: ['acp'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    }, timeoutMs);
  }

  function replay(frames: typeof v3Frames): void {
    for (const frame of frames) transport.notify(frame.method, frame.params);
  }

  beforeEach(async () => {
    const proc = createNativeProcess();
    transport = new ACPJSONRPCTransport({ input: proc.stdin, output: proc.stdout });
    transport.onRequest('initialize', () => ({ protocolVersion: 1 }));
    transport.start();
    connection = connect(50);
    await connection.initialize();
  });

  afterEach(async () => {
    await connection.shutdown();
    transport.dispose();
  });

  it('should return 25 commands and 12 skills from the V2 frame', async () => {
    transport.onRequest('session/new', () => {
      replay(v2Frames);
      return { sessionId: 'sess_fixture' };
    });

    const commands = await connection.listCommands('/vault');

    expect(commands.filter(c => c.kind === 'skill')).toHaveLength(12);
    expect(commands.filter(c => c.kind !== 'skill')).toHaveLength(25);
  });

  it('should return only the 12 skills from V3 frames when one frame precedes and two follow the session/new response', async () => {
    transport.onRequest('session/new', () => {
      replay(v3Frames.slice(0, 1));
      setTimeout(() => replay(v3Frames.slice(1)), 5);
      return { sessionId: 'sess_fixture' };
    });

    const commands = await connection.listCommands('/vault');

    expect(commands.map(c => c.kind)).toEqual(Array(12).fill('skill'));
  });

  it('should return only the 12 skills from V3 frames when all three follow the session/new response', async () => {
    transport.onRequest('session/new', () => {
      setTimeout(() => replay(v3Frames), 5);
      return { sessionId: 'sess_fixture' };
    });

    const commands = await connection.listCommands('/vault');

    expect(commands.map(c => c.kind)).toEqual(Array(12).fill('skill'));
  });

  it('should return no custom-agent entries from V3 frames', async () => {
    transport.onRequest('session/new', () => {
      replay(v3Frames);
      return { sessionId: 'sess_fixture' };
    });

    const commands = await connection.listCommands('/vault');

    expect(commands.some(c => c.name === 'general-task-execution')).toBe(false);
  });

  it('should return an empty list when V3 sends agents but no skills', async () => {
    transport.onRequest('session/new', () => {
      replay(v3Frames.slice(0, 2));
      return { sessionId: 'sess_fixture' };
    });

    await expect(connection.listCommands('/vault')).resolves.toEqual([]);
  });

  it('should return an empty list after the timeout when no V3 frame arrives', async () => {
    transport.onRequest('session/new', () => ({ sessionId: 'sess_fixture' }));

    await expect(connection.listCommands('/vault')).resolves.toEqual([]);
  });
});

describe('KiroExecutionNativeConnection launch', () => {
  let connection: KiroExecutionNativeConnectionImpl;

  afterEach(async () => {
    await connection.shutdown();
  });

  it('should launch kiro-cli with the arguments it was given', () => {
    createNativeProcess();

    connection = new KiroExecutionNativeConnectionImpl({
      args: ['acp', '--agent-engine', 'v2'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    });

    expect(vi.mocked(spawn).mock.calls.at(-1)?.[1]).toEqual(['acp', '--agent-engine', 'v2']);
  });
});

describe('KiroExecutionNativeConnection context usage', () => {
  it('should forward a V2 _kiro.dev/metadata percentage as a context_usage notification', async () => {
    const proc = createNativeProcess();
    const transport = new ACPJSONRPCTransport({ input: proc.stdin, output: proc.stdout });
    transport.onRequest('initialize', () => ({ protocolVersion: 1 }));
    transport.start();
    const connection = new KiroExecutionNativeConnectionImpl({
      args: ['acp'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    });
    await connection.initialize();
    const received: unknown[] = [];
    connection.onNotification(notification => received.push(notification.update));

    transport.notify('_kiro.dev/metadata', { sessionId: 's1', contextUsagePercentage: 12.4 });
    await tick();

    expect(received).toEqual([{
      _meta: { kiro: { kind: 'context_usage', usagePercentage: 12.4 } },
      sessionUpdate: 'session_info_update',
    }]);
    await connection.shutdown();
    transport.dispose();
  });
});

describe('KiroExecutionNativeConnection callExtension', () => {
  it('should send the extension method with its params and return the result', async () => {
    const proc = createNativeProcess();
    const transport = new ACPJSONRPCTransport({ input: proc.stdin, output: proc.stdout });
    let received: unknown;
    transport.onRequest('_kiro/session/compact', params => {
      received = params;
      return { success: true };
    });
    transport.start();
    const connection = new KiroExecutionNativeConnectionImpl({
      args: ['acp'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    });

    const result = await connection.callExtension('_kiro/session/compact', { sessionId: 'sess_1' });

    expect({ received, result }).toEqual({ received: { sessionId: 'sess_1' }, result: { success: true } });
    await connection.shutdown();
    transport.dispose();
  });
});

describe('KiroExecutionNativeConnection loaded context', () => {
  it('should report an MCP status snapshot to the loaded-context listener', async () => {
    const proc = createNativeProcess();
    const transport = new ACPJSONRPCTransport({ input: proc.stdin, output: proc.stdout });
    transport.onRequest('initialize', () => ({ protocolVersion: 1 }));
    transport.start();
    const connection = new KiroExecutionNativeConnectionImpl({
      args: ['acp'],
      command: '/opt/kiro-cli',
      cwd: '/vault',
      env: {},
      requestExtension: async () => null,
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      version: 'test',
    });
    await connection.initialize();
    const events: unknown[] = [];
    connection.onLoadedContext(event => events.push(event));

    transport.notify('_kiro/mcp/status', {
      servers: [{ name: 'demo', status: 'connected', tools: [{ name: 'ping', inputSchema: {} }] }],
      sessionId: 'session-kiro',
    });
    await tick();

    expect(events).toEqual([{
      kind: 'mcp',
      servers: [{ errorMessage: undefined, name: 'demo', status: 'connected', toolNames: ['ping'] }],
      sessionId: 'session-kiro',
    }]);
    await connection.shutdown();
    transport.dispose();
  });
});
