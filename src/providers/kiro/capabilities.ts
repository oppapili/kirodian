import type { ProviderCapabilities } from '../../core/providers/types';
import { parseKiroProviderState } from './types';

// Kiro speaks standard ACP plus its own `_kiro.dev/*` extensions. It does NOT
// implement the `x.ai/*` fork, rewind, or interject extensions, so those
// capabilities are disabled here (V3 conversations add fork below). Reasoning effort, image prompts, native
// history, and provider commands are all supported by the Kiro ACP agent.
// Kiro always persists native conversation history, so it has no ephemeral-session
// mode (`supportsEphemeralSessions: false`).
export const KIRO_PROVIDER_CAPABILITIES: Readonly<ProviderCapabilities> = Object.freeze({
  providerId: 'kiro',
  reasoningControl: 'effort',
  supportsEphemeralSessions: false,
  supportsFork: false,
  supportsImageAttachments: true,
  supportsNativeHistory: true,
  supportsProviderCommands: true,
  supportsResponseThroughput: false,
  supportsRewind: false,
  supportsTurnSteer: false,
});

// A conversation created by the V3 engine can fork at a message (`session/fork`, advertised by
// `initialize`) and rewind files and conversation together (`_kiro/checkpoint/revertMultiple`,
// unpublished). The engine-independent capabilities above stay without both, so V2 conversations
// show neither action.
export const KIRO_V3_PROVIDER_CAPABILITIES: Readonly<ProviderCapabilities> = Object.freeze({
  ...KIRO_PROVIDER_CAPABILITIES,
  supportsFork: true,
  supportsRewind: true,
  // `_kiro/checkpoint/revertMultiple` always restores the files too; a conversation-only
  // branch is what the fork action is for.
  supportsConversationOnlyRewind: false,
});

/** Capabilities of one Kiro conversation, chosen by the engine recorded in its provider state. */
export function getKiroConversationCapabilities(
  providerState?: Record<string, unknown>,
): ProviderCapabilities {
  return parseKiroProviderState(providerState).engine === 'v3'
    ? KIRO_V3_PROVIDER_CAPABILITIES
    : KIRO_PROVIDER_CAPABILITIES;
}
