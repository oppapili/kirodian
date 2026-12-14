import type { ACPInitializeResponse } from '@/providers/acp';
import {
  createKiroNativeSessionService,
  KiroSessionNotOwnedError,
} from '@/providers/kiro/app/KiroNativeSessions';
import type { KiroExecutionNativeConnection } from '@/providers/kiro/execution/KiroExecutionBackend';

import { runtimeHostFor } from '../../../../helpers/providerRuntimeHost';

const OWN_ID = 'sess_11111111-1111-4111-8111-111111111111';
const OTHER_ID = 'sess_22222222-2222-4222-8222-222222222222';

const ADVERTISED = {
  agentCapabilities: {
    _meta: { kiro: {} },
    sessionCapabilities: { delete: {}, list: {} },
  },
  protocolVersion: 1,
} as ACPInitializeResponse;

function createService(options: { initialized?: ACPInitializeResponse; sessions?: unknown[] } = {}) {
  const calls: string[] = [];
  const service = createKiroNativeSessionService(runtimeHostFor({ settings: {} }, 'kiro'), {
    create: () => ({
      deleteSession: async (request: { sessionId: string }) => {
        calls.push(`delete:${request.sessionId}`);
        return {};
      },
      initialize: async () => options.initialized ?? ADVERTISED,
      listSessions: async () => ({ sessions: options.sessions ?? [] }),
      shutdown: async () => { calls.push('shutdown'); },
    } as unknown as KiroExecutionNativeConnection),
  }, async () => ({ args: ['acp', '--agent-engine', 'v3'], engineFlagSupported: true }));
  return { calls, service };
}

describe('createKiroNativeSessionService', () => {
  it('should list sessions newest first with a missing title as an empty string', async () => {
    const { service } = createService({
      sessions: [
        { cwd: '/a', sessionId: OWN_ID, title: 'old', updatedAt: '2026-01-01T00:00:00Z' },
        { cwd: '/b', sessionId: OTHER_ID, updatedAt: '2026-02-01T00:00:00Z' },
        { cwd: '/c', title: 'no id' },
      ],
    });

    const sessions = await service.list();

    expect(sessions.map(({ sessionId, title }) => [sessionId, title])).toEqual([[OTHER_ID, ''], [OWN_ID, 'old']]);
  });

  it('should delete a session that the caller saved', async () => {
    const { calls, service } = createService();

    await service.deleteOwned(OWN_ID, new Set([OWN_ID]));

    expect(calls).toEqual([`delete:${OWN_ID}`, 'shutdown']);
  });

  it('should refuse a session the caller did not save before starting a process', async () => {
    const { calls, service } = createService();

    await expect(service.deleteOwned(OTHER_ID, new Set([OWN_ID]))).rejects.toBeInstanceOf(KiroSessionNotOwnedError);
    expect(calls).toEqual([]);
  });

  it('should not send delete when initialize does not advertise it', async () => {
    const { calls, service } = createService({
      initialized: { agentCapabilities: { _meta: { kiro: {} }, sessionCapabilities: { list: {} } }, protocolVersion: 1 } as ACPInitializeResponse,
    });

    await expect(service.deleteOwned(OWN_ID, new Set([OWN_ID]))).rejects.toThrow('does not advertise');
    expect(calls).toEqual(['shutdown']);
  });
});
