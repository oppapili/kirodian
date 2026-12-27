import type { ConversationMeta, ConversationOriginKind } from '@/core/types';

export interface SessionLineageParent {
  readonly kind: ConversationOriginKind;
  readonly title: string;
}

/** The session that started `conversation`, while it still exists; deleted or self-referencing origins show none. */
export function findLineageParent(
  conversation: ConversationMeta,
  conversations: readonly ConversationMeta[],
): SessionLineageParent | null {
  const { origin } = conversation;
  if (!origin || origin.conversationId === conversation.id) return null;
  const parent = conversations.find(candidate => candidate.id === origin.conversationId);
  return parent ? { kind: origin.kind, title: parent.title } : null;
}
