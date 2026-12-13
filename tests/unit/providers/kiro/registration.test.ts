import { ProviderWorkspaceRegistry } from '@/core/providers/ProviderWorkspaceRegistry';
import type { ProviderHistoryInput } from '@/core/providers/types';
import { kiroProviderRegistration } from '@/providers/kiro/registration';

const REPLAYED = [{ content: 'hi', id: 'u1', role: 'user', timestamp: 1 }];

function v3Conversation(): ProviderHistoryInput {
  return {
    messages: [],
    providerId: 'kiro',
    providerState: { engine: 'v3' },
    sessionId: 'sess_1',
  } as ProviderHistoryInput;
}

describe('kiroProviderRegistration history service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should restore a V3 conversation through the workspace replay loader', async () => {
    const loadReplayHistory = vi.fn(async () => ({ messages: REPLAYED }));
    vi.spyOn(ProviderWorkspaceRegistry, 'requireServices')
      .mockReturnValue({ loadReplayHistory } as never);

    const result = await kiroProviderRegistration.historyService
      .hydrateConversationHistory(v3Conversation(), '/vault');

    expect(result.messages).toEqual(REPLAYED);
  });

  it('should pass the session id and vault path to the replay loader', async () => {
    const loadReplayHistory = vi.fn(async () => ({ messages: REPLAYED }));
    vi.spyOn(ProviderWorkspaceRegistry, 'requireServices')
      .mockReturnValue({ loadReplayHistory } as never);

    await kiroProviderRegistration.historyService
      .hydrateConversationHistory(v3Conversation(), '/vault');

    expect(loadReplayHistory).toHaveBeenCalledWith('sess_1', '/vault');
  });
});
