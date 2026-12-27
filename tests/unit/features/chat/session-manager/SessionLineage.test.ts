import type { ConversationMeta } from '@/core/types';
import { findLineageParent } from '@/features/chat/session-manager/SessionLineage';

function meta(id: string, overrides: Partial<ConversationMeta> = {}): ConversationMeta {
  return {
    id,
    providerId: 'kiro',
    title: `title-${id}`,
    createdAt: 1,
    lastActivityAt: 1,
    messageCount: 1,
    preview: '',
    ...overrides,
  };
}

describe('findLineageParent', () => {
  it('should return the source session of a fork', () => {
    const source = meta('source', { title: '元の会話' });
    const fork = meta('fork', { origin: { kind: 'fork', conversationId: 'source' } });

    expect(findLineageParent(fork, [source, fork])).toEqual({ kind: 'fork', title: '元の会話' });
  });

  it('should return the caller of a session started by a session tool', () => {
    const caller = meta('caller');
    const started = meta('started', { origin: { kind: 'session-tool', conversationId: 'caller' } });

    expect(findLineageParent(started, [caller, started])?.kind).toBe('session-tool');
  });

  it('should return null when the source session was deleted', () => {
    const fork = meta('fork', { origin: { kind: 'fork', conversationId: 'gone' } });

    expect(findLineageParent(fork, [fork])).toBeNull();
  });

  it('should return null for a session that points at itself', () => {
    const loop = meta('loop', { origin: { kind: 'fork', conversationId: 'loop' } });

    expect(findLineageParent(loop, [loop])).toBeNull();
  });

  it('should return null for a session the user started', () => {
    const plain = meta('plain');

    expect(findLineageParent(plain, [plain])).toBeNull();
  });
});
