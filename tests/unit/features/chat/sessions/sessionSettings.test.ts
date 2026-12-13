import { ProviderRegistry } from '@/core/providers/ProviderRegistry';
import type { ProviderCapabilities } from '@/core/providers/types';
import type { ChatFeatureHost } from '@/features/chat/ChatFeatureHost';
import { getSessionCapabilities } from '@/features/chat/sessions/sessionSettings';

const STATIC_CAPABILITIES = { providerId: 'p', supportsFork: false } as ProviderCapabilities;
const CONVERSATION_CAPABILITIES = { providerId: 'p', supportsFork: true } as ProviderCapabilities;

function plugin(summary: unknown): ChatFeatureHost {
  return { getConversationSummary: () => summary } as unknown as ChatFeatureHost;
}

describe('getSessionCapabilities', () => {
  beforeEach(() => {
    vi.spyOn(ProviderRegistry, 'getRegisteredProviderIds').mockReturnValue(['p']);
    vi.spyOn(ProviderRegistry, 'getCapabilities').mockImplementation(
      (_id, state) => (state ? CONVERSATION_CAPABILITIES : STATIC_CAPABILITIES),
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it('should return the capabilities the conversation summary resolved from its provider state', () => {
    const summary = { capabilities: CONVERSATION_CAPABILITIES, providerId: 'p' };

    const capabilities = getSessionCapabilities({ conversationId: 'c1', providerId: 'p' } as never, plugin(summary));

    expect(capabilities.supportsFork).toBe(true);
  });

  it('should resolve the capabilities from the given conversation provider state', () => {
    const conversation = { providerId: 'p', providerState: { engine: 'v3' } } as never;

    const capabilities = getSessionCapabilities({ conversationId: 'c1', providerId: 'p' } as never, plugin(null), conversation);

    expect(capabilities.supportsFork).toBe(true);
  });

  it('should fall back to the provider capabilities when the tab has no conversation', () => {
    const capabilities = getSessionCapabilities({ conversationId: null, providerId: 'p' } as never, plugin(null));

    expect(capabilities.supportsFork).toBe(false);
  });
});
