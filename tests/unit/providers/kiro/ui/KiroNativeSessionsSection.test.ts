import type { KiroNativeSession, KiroNativeSessionService } from '@/providers/kiro/app/KiroNativeSessions';
import {
  deleteKiroNativeSession,
  type KiroNativeSessionDeleteDeps,
} from '@/providers/kiro/ui/KiroNativeSessionsSection';

const SESSION: KiroNativeSession = { cwd: '/w', sessionId: 'sess-own', title: 'Mine', updatedAt: 1 };

function createDeps(options: { confirmed?: boolean; isRunning?: boolean; saved?: string[]; deleteFails?: boolean } = {}) {
  const calls: string[] = [];
  const saved = options.saved ?? ['sess-own'];
  const service: KiroNativeSessionService = {
    deleteOwned: async (sessionId, ownedSessionIds) => {
      calls.push(`native:${sessionId}:${ownedSessionIds.has(sessionId)}`);
      if (options.deleteFails) throw new Error('native failed');
    },
    list: async () => [],
  };
  const deps: KiroNativeSessionDeleteDeps = {
    confirmDelete: async () => { calls.push('confirm'); return options.confirmed ?? true; },
    context: {
      deleteSavedConversation: async id => { calls.push(`conversation:${id}`); },
      getSavedProviderSessions: async () => new Map(saved.map(id => [id, {
        conversationId: `conv-${id}`,
        isRunning: options.isRunning ?? false,
      }])),
    },
    service,
  };
  return { calls, deps };
}

describe('deleteKiroNativeSession', () => {
  it('should delete the native session before the Kirodian conversation after a confirmation', async () => {
    const { calls, deps } = createDeps();

    await deleteKiroNativeSession(deps, SESSION);

    expect(calls).toEqual(['confirm', 'native:sess-own:true', 'conversation:conv-sess-own']);
  });

  it('should refuse a session that Kirodian did not save without asking or deleting', async () => {
    const { calls, deps } = createDeps({ saved: ['sess-other'] });

    const result = await deleteKiroNativeSession(deps, SESSION);

    expect({ calls, result }).toEqual({ calls: [], result: 'notOwned' });
  });

  it('should refuse a session whose conversation is running', async () => {
    const { calls, deps } = createDeps({ isRunning: true });

    const result = await deleteKiroNativeSession(deps, SESSION);

    expect({ calls, result }).toEqual({ calls: [], result: 'running' });
  });

  it('should change nothing when the user cancels', async () => {
    const { calls, deps } = createDeps({ confirmed: false });

    const result = await deleteKiroNativeSession(deps, SESSION);

    expect({ calls, result }).toEqual({ calls: ['confirm'], result: 'cancelled' });
  });

  it('should keep the Kirodian conversation when the native delete fails', async () => {
    const { calls, deps } = createDeps({ deleteFails: true });

    await expect(deleteKiroNativeSession(deps, SESSION)).rejects.toThrow('native failed');
    expect(calls).not.toContain('conversation:conv-sess-own');
  });
});
