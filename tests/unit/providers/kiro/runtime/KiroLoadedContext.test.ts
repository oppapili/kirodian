import {
  KiroLoadedContextStore,
  parseKiroMcpStatus,
  parseKiroSkillItems,
  parseKiroSteeringDocuments,
  sanitizeKiroErrorMessage,
} from '@/providers/kiro/runtime/KiroLoadedContext';

// Frames reduced from kiro-cli 3.10.2 `session/new` captures: names, states and
// the failure text only (no tool schemas, URIs or headers).
const mcp = (servers: unknown[], sessionId = 's1') => ({ servers, sessionId });

describe('parseKiroMcpStatus', () => {
  it('should keep the failure text and tool names of a server', () => {
    const event = parseKiroMcpStatus(mcp([
      { name: 'a', status: 'failed', errorMessage: 'spawn x ENOENT', tools: [] },
      { name: 'b', status: 'connected', tools: [{ name: 'ping', inputSchema: { type: 'object' } }] },
    ]));

    expect(event).toMatchObject({
      kind: 'mcp',
      servers: [
        { errorMessage: 'spawn x ENOENT', name: 'a', status: 'failed', toolNames: [] },
        { name: 'b', status: 'connected', toolNames: ['ping'] },
      ],
    });
  });

  it('should return null for a frame without servers', () => {
    expect(parseKiroMcpStatus({ sessionId: 's1' })).toBeNull();
  });

  it('should collapse a repeated server name into one entry', () => {
    const event = parseKiroMcpStatus(mcp([
      { name: 'a', status: 'connecting' },
      { name: 'a', status: 'connected' },
    ]));

    expect(event).toMatchObject({ servers: [{ name: 'a', status: 'connected' }] });
  });
});

describe('parseKiroSteeringDocuments / parseKiroSkillItems', () => {
  it('should read steering names and scope without the file URI', () => {
    const event = parseKiroSteeringDocuments({
      documents: [{ name: 'code', scope: 'global', type: 'steering', uri: 'file:///home/u/.kiro/steering/code.md' }],
      sessionId: 's1',
      status: 'success',
    });

    expect(event).toEqual({ items: [{ name: 'code', scope: 'global' }], kind: 'steering', sessionId: 's1' });
  });

  it('should ignore a steering frame whose status is not success', () => {
    expect(parseKiroSteeringDocuments({ documents: [], sessionId: 's1', status: 'error' })).toBeNull();
  });

  it('should keep only skill items', () => {
    const event = parseKiroSkillItems({
      items: [{ name: 'a', type: 'skill' }, { name: 'b', type: 'other' }],
      sessionId: 's1',
      status: 'success',
    });

    expect(event).toMatchObject({ items: [{ name: 'a' }], kind: 'skills' });
  });
});

describe('sanitizeKiroErrorMessage', () => {
  it('should remove bearer tokens and URL query strings', () => {
    const text = sanitizeKiroErrorMessage('401 for https://user:pw@host.example/mcp?token=abc with Bearer abc.def');

    expect(text).toBe('401 for https://host.example/mcp with Bearer <redacted>');
  });

  it('should cut long text', () => {
    expect(sanitizeKiroErrorMessage('x'.repeat(500))).toHaveLength(201);
  });
});

describe('KiroLoadedContextStore', () => {
  it('should replace MCP servers on each snapshot instead of adding to them', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroMcpStatus(mcp([{ name: 'a', status: 'connecting' }, { name: 'b', status: 'connecting' }]))!);
    store.apply(parseKiroMcpStatus(mcp([{ name: 'a', status: 'connected' }, { name: 'b', status: 'connected' }]))!);

    expect(store.latest()?.mcpServers.map(server => `${server.name}:${server.status}`)).toEqual(['a:connected', 'b:connected']);
  });

  it('should report a failed server only the first time', () => {
    const store = new KiroLoadedContextStore();
    const frame = parseKiroMcpStatus(mcp([{ name: 'a', status: 'failed' }]))!;

    expect([store.apply(frame), store.apply(frame)]).toEqual([['a'], []]);
  });

  it('should keep steering when an MCP snapshot arrives', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroSteeringDocuments({ documents: [{ name: 'code' }], sessionId: 's1' })!);
    store.apply(parseKiroMcpStatus(mcp([]))!);

    expect(store.latest()?.steering).toEqual([{ name: 'code', scope: undefined }]);
  });

  it('should return the session that reported last', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroMcpStatus(mcp([], 's1'))!);
    store.apply(parseKiroMcpStatus(mcp([], 's2'))!);
    store.apply(parseKiroSkillItems({ items: [], sessionId: 's1' })!);

    expect(store.latest()?.sessionId).toBe('s1');
  });

  it('should notify subscribers until they unsubscribe', () => {
    const store = new KiroLoadedContextStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.apply(parseKiroMcpStatus(mcp([]))!);
    unsubscribe();
    store.apply(parseKiroMcpStatus(mcp([]))!);

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
