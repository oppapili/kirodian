import type { ProviderHistoryInput } from '@/core/providers/types';
import { KiroConversationHistoryService } from '@/providers/kiro/history/KiroConversationHistoryService';

function conversation(overrides: Partial<ProviderHistoryInput> = {}): ProviderHistoryInput {
  return {
    messages: [],
    providerId: 'kiro',
    providerState: { engine: 'v3' },
    sessionId: 'sess_1',
    ...overrides,
  } as ProviderHistoryInput;
}

const REPLAYED = [{ content: 'hi', id: 'u1', role: 'user', timestamp: 1 }];
const PATH_CONTEXT = {
  config: {},
  environment: {},
  environmentText: '',
  hostPlatform: 'linux',
  vaultPath: '/vault',
} as never;

describe('KiroConversationHistoryService V3 sessions', () => {
  it('should hydrate a v3 conversation from the replay loader', async () => {
    const service = new KiroConversationHistoryService(async () => ({ messages: REPLAYED as never }));

    const result = await service.hydrateConversationHistory(conversation(), '/vault', PATH_CONTEXT);

    expect(result.messages).toEqual(REPLAYED);
  });

  it('should leave a v3 conversation untouched when no replay loader is set', async () => {
    const service = new KiroConversationHistoryService();

    const result = await service.hydrateConversationHistory(conversation(), '/vault', PATH_CONTEXT);

    expect(result.messages).toEqual([]);
  });

  it('should not replay a v3 conversation that already has messages', async () => {
    const loader = vi.fn(async () => ({ messages: REPLAYED as never }));
    const service = new KiroConversationHistoryService(loader);

    await service.hydrateConversationHistory(
      conversation({ messages: REPLAYED as never }),
      '/vault',
      PATH_CONTEXT,
    );

    expect(loader).not.toHaveBeenCalled();
  });

  it('should not use the replay loader for a v2 conversation', async () => {
    const loader = vi.fn(async () => ({ messages: REPLAYED as never }));
    const service = new KiroConversationHistoryService(loader);

    await service.hydrateConversationHistory(
      conversation({ providerState: { engine: 'v2' } }),
      '/vault',
    );

    expect(loader).not.toHaveBeenCalled();
  });

  it('should not observe a history file revision for a v3 conversation', async () => {
    const service = new KiroConversationHistoryService();

    expect(await service.readNativeHistoryRevision(conversation(), '/vault', PATH_CONTEXT)).toBeNull();
  });

  it('should leave the conversation empty instead of failing when the replay cannot run', async () => {
    const service = new KiroConversationHistoryService(async () => {
      throw new Error('kiro-cli is not logged in');
    });

    const result = await service.hydrateConversationHistory(conversation(), '/vault', PATH_CONTEXT);

    expect(result.messages).toEqual([]);
  });
});

describe('KiroConversationHistoryService fork state', () => {
  const service = new KiroConversationHistoryService();

  it('should record the engine of the parent so the child is opened by the same engine', () => {
    const state = service.buildForkProviderState('parent', 'reply-1-say', { engine: 'v3' });

    expect(state).toEqual({ engine: 'v3', forkSource: { resumeAt: 'reply-1-say', sessionId: 'parent' } });
  });

  it('should record no engine for a parent without one', () => {
    const state = service.buildForkProviderState('parent', 'reply-1-say', {});

    expect(state).toEqual({ forkSource: { resumeAt: 'reply-1-say', sessionId: 'parent' } });
  });
});
