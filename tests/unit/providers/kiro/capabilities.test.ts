import { getKiroConversationCapabilities, KIRO_PROVIDER_CAPABILITIES } from '@/providers/kiro/capabilities';

describe('KIRO_PROVIDER_CAPABILITIES', () => {
  // Kiro does not implement xAI's fork/rewind/interject ACP extensions, so these
  // must stay disabled; enabling them would drive calls Kiro cannot answer.
  it('disables the xAI-only fork, rewind, and turn-steer capabilities', () => {
    expect(KIRO_PROVIDER_CAPABILITIES.supportsFork).toBe(false);
    expect(KIRO_PROVIDER_CAPABILITIES.supportsRewind).toBe(false);
    expect(KIRO_PROVIDER_CAPABILITIES.supportsTurnSteer).toBe(false);
  });

  it('keeps the capabilities Kiro does support', () => {
    expect(KIRO_PROVIDER_CAPABILITIES.providerId).toBe('kiro');
    expect(KIRO_PROVIDER_CAPABILITIES.reasoningControl).toBe('effort');
    expect(KIRO_PROVIDER_CAPABILITIES.supportsImageAttachments).toBe(true);
    expect(KIRO_PROVIDER_CAPABILITIES.supportsNativeHistory).toBe(true);
  });

  // Kiro always persists native conversation history, so it has no ephemeral
  // (in-memory-only) session mode -- this must stay false.
  it('disables ephemeral sessions because Kiro always persists native history', () => {
    expect(KIRO_PROVIDER_CAPABILITIES.supportsEphemeralSessions).toBe(false);
  });
});

describe('getKiroConversationCapabilities', () => {
  it('should offer fork for a conversation created by the V3 engine', () => {
    expect(getKiroConversationCapabilities({ engine: 'v3' }).supportsFork).toBe(true);
  });

  it('should offer rewind of files and conversation for a V3 conversation', () => {
    expect(getKiroConversationCapabilities({ engine: 'v3' }))
      .toMatchObject({ supportsRewind: true, supportsConversationOnlyRewind: false });
  });

  it('should keep rewind off for a V2 conversation', () => {
    expect(getKiroConversationCapabilities({ engine: 'v2' }).supportsRewind).toBe(false);
  });

  it('should not offer fork for a V2 conversation', () => {
    expect(getKiroConversationCapabilities({ engine: 'v2' }).supportsFork).toBe(false);
  });

  it('should not offer fork for a conversation without a recorded engine', () => {
    expect(getKiroConversationCapabilities(undefined).supportsFork).toBe(false);
  });
});
