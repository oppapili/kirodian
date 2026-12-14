import { KiroExecutionSession } from '@/providers/kiro/execution/KiroExecutionSession';

type Listener = (notification: { sessionId: string; update: unknown }) => void;

// The session's native state is private and its startup needs a running kiro-cli, so the
// tests set only the fields the session actions read. Frames follow kiro-cli 3.10.2 (V3).
function createSession(options: { active?: boolean; actions?: readonly string[]; loaded?: string | null } = {}) {
  const listeners = new Set<Listener>();
  const callExtension = vi.fn(async (_method: string, _params: unknown): Promise<unknown> => ({ success: true }));
  const native = {
    callExtension,
    onNotification: (listener: Listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const session = Object.create(KiroExecutionSession.prototype) as KiroExecutionSession;
  Object.assign(session, {
    active: options.active ? {} : null,
    nativeOwner: {
      initialized: true,
      loadedSessionId: options.loaded === undefined ? 'sess_1' : options.loaded,
      native,
      sessionActions: options.actions ?? ['compact', 'export'],
    },
    providerSessionId: 'sess_1',
  });
  const emit = (sessionId: string, percentage: number) => {
    for (const listener of listeners) {
      listener({
        sessionId,
        update: {
          sessionUpdate: 'session_info_update',
          _meta: { kiro: { kind: 'context_usage', usagePercentage: percentage } },
        },
      });
    }
  };
  return { callExtension, emit, listeners, session };
}

describe('KiroExecutionSession session actions', () => {
  it('should offer the advertised actions while idle', () => {
    expect(createSession().session.availableSessionActions).toEqual(['compact', 'export']);
  });

  it('should offer nothing while a turn runs', () => {
    expect(createSession({ active: true }).session.availableSessionActions).toEqual([]);
  });

  it('should offer nothing when the native session is not loaded in this process', () => {
    expect(createSession({ loaded: null }).session.availableSessionActions).toEqual([]);
  });

  it('should offer nothing on V2, which advertises no actions', () => {
    expect(createSession({ actions: [] }).session.availableSessionActions).toEqual([]);
  });

  it('should compact through the extension method and return the usage reported meanwhile', async () => {
    const { callExtension, emit, session } = createSession();
    callExtension.mockImplementationOnce(async () => {
      emit('other-session', 77);
      emit('sess_1', 2);
      return { success: true };
    });

    const result = await session.compactSession();

    expect({ call: callExtension.mock.calls[0], usage: result.usage?.percentage })
      .toEqual({ call: ['_kiro/session/compact', { sessionId: 'sess_1' }], usage: 2 });
  });

  it('should stop listening after compaction fails', async () => {
    const { callExtension, listeners, session } = createSession();
    callExtension.mockResolvedValueOnce({ success: false });
    await expect(session.compactSession()).rejects.toThrow('did not confirm');
    expect(listeners.size).toBe(0);
  });

  it('should refuse to compact when the action is not offered', async () => {
    const { callExtension, session } = createSession({ actions: ['export'] });
    await expect(session.compactSession()).rejects.toThrow('cannot compact');
    expect(callExtension).not.toHaveBeenCalled();
  });

  it('should return the export file kiro-cli wrote', async () => {
    const { callExtension, session } = createSession();
    const filePath = '/tmp/kiro-exports-AbC123/kiro-session-sess_1.zip';
    callExtension.mockResolvedValueOnce({ success: true, filePath });
    await expect(session.exportSession()).resolves.toMatchObject({ filePath });
  });
});
