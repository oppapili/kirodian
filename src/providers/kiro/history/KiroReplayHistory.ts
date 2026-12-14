import type {
  ACPLoadSessionRequest,
  ACPLoadSessionResponse,
  ACPSessionNotification,
} from '../../acp';
import { type ParsedKiroHistory, parseKiroHistoryContent } from './KiroHistoryStore';

/** The conversation updates kiro-cli V3 replays through `session/load`. */
const REPLAYED_CONVERSATION_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'user_message_chunk',
]);

const MESSAGE_CHUNK_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
]);

/** The part of the native connection a replay needs. */
interface KiroReplayConnection {
  loadSession(request: ACPLoadSessionRequest): Promise<ACPLoadSessionResponse>;
  onNotification(listener: (notification: ACPSessionNotification) => void): () => void;
}

/**
 * Collects the `session/update` frames that `session/load` replays and turns them into
 * conversation messages through the existing `session/update` history parser.
 *
 * Only frames carrying `_meta.kiro.replay: true` count, so an engine that does not
 * replay (V2) leaves the collector empty.
 */
export class KiroReplayCollector {
  private readonly lines: string[] = [];
  private turnOpen = false;

  constructor(private readonly sessionId: string) {}

  /** Whether any replayed frame has been collected. */
  get isEmpty(): boolean {
    return this.lines.length === 0;
  }

  accept(notification: ACPSessionNotification): void {
    if (notification.sessionId !== this.sessionId) return;
    const update = notification.update as unknown as Record<string, unknown>;
    const kiro = readKiroMeta(update);
    if (kiro?.replay !== true) return;
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : '';
    if (kind === 'session_info_update' && kiro.kind === 'turn_end') {
      this.endTurn();
      return;
    }
    if (!REPLAYED_CONVERSATION_UPDATES.has(kind)) return;
    // A subagent's own output belongs to its tool call, not to the main conversation.
    if (MESSAGE_CHUNK_UPDATES.has(kind) && typeof kiro.agentSubtaskId === 'string') return;
    // The history parser takes a reply's id from `messageId`; V3 sends it inside `_meta.kiro`,
    // and it is the id `session/fork` accepts.
    const replyId = kind === 'agent_message_chunk' && typeof kiro.messageId === 'string'
      ? { messageId: kiro.messageId }
      : {};
    this.push({ ...update, ...replyId }, kiro);
    this.turnOpen = true;
  }

  /** Builds the messages from the frames collected so far. */
  build(): ParsedKiroHistory {
    this.endTurn();
    return parseKiroHistoryContent(this.lines.join('\n'), this.sessionId);
  }

  // The history parser commits a turn on `turn_completed`. V3 marks the end with a
  // `turn_end` frame, and a replayed V2 session has none, so build() closes the last turn.
  private endTurn(): void {
    if (!this.turnOpen) return;
    this.turnOpen = false;
    this.push({ sessionUpdate: 'turn_completed' }, undefined);
  }

  private push(update: Record<string, unknown>, kiro: Record<string, unknown> | undefined): void {
    const timestamp = typeof kiro?.timestamp === 'string' ? Date.parse(kiro.timestamp) : NaN;
    this.lines.push(JSON.stringify({
      method: 'session/update',
      params: { sessionId: this.sessionId, update },
      ...(Number.isFinite(timestamp) ? { timestamp } : {}),
    }));
  }
}

/**
 * Runs `session/load` and returns the conversation the agent replays during it.
 * The collector listens before the request is sent, so frames that arrive ahead of
 * the response are kept.
 */
export async function loadKiroSessionReplay(
  connection: KiroReplayConnection,
  request: ACPLoadSessionRequest,
): Promise<{ history: ParsedKiroHistory; response: ACPLoadSessionResponse }> {
  const collector = new KiroReplayCollector(request.sessionId);
  const unsubscribe = connection.onNotification(notification => collector.accept(notification));
  try {
    const response = await connection.loadSession(request);
    return { history: collector.build(), response };
  } finally {
    unsubscribe();
  }
}

function readKiroMeta(update: Record<string, unknown>): Record<string, unknown> | undefined {
  const meta = update._meta;
  if (!meta || typeof meta !== 'object') return undefined;
  const kiro = (meta as Record<string, unknown>).kiro;
  return kiro && typeof kiro === 'object' ? kiro as Record<string, unknown> : undefined;
}
