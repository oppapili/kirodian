import { diffFromReplacements } from '@/core/tools/toolDiff';
import { t } from '@/i18n/i18n';

import type { ACPPermissionPresentation, ACPRequestPermissionRequest } from '../../acp';

const MAX_REMEMBERED_TOOL_CALLS = 200;
const MAX_DESCRIPTION_LINES = 60;

interface FileChange {
  /** False when only the new content is known, so the old content is not part of the display. */
  readonly hasOldText: boolean;
  readonly newText: string;
  readonly oldText: string;
  readonly path: string;
}

interface ToolCallRecord {
  changes: FileChange[];
  rawInput?: Record<string, unknown>;
}

/**
 * Remembers what the agent streamed about each tool call, because a V3 approval request carries
 * only the tool call's title: the file and new content (`rawInput`) arrive in the update before
 * the request, and the old/new `diff` content arrives before the follow-up "Review changes"
 * request (checked on kiro-cli 3.10.2).
 */
export class KiroToolCallMemory {
  // shortcut: oldest calls are dropped past a fixed cap, a turn rarely holds that many pending approvals.
  private readonly calls = new Map<string, ToolCallRecord>();

  observe(update: unknown): void {
    const value = asRecord(update);
    if (!value || (value.sessionUpdate !== 'tool_call' && value.sessionUpdate !== 'tool_call_update')) return;
    const id = value.toolCallId;
    if (typeof id !== 'string') return;

    const record = this.calls.get(id) ?? { changes: [] };
    const rawInput = asRecord(value.rawInput);
    if (rawInput) record.rawInput = rawInput;
    const changes = readDiffContent(value.content);
    if (changes.length > 0) record.changes = changes;

    this.calls.delete(id);
    this.calls.set(id, record);
    if (this.calls.size > MAX_REMEMBERED_TOOL_CALLS) {
      this.calls.delete(this.calls.keys().next().value as string);
    }
  }

  /** File changes known for a tool call: the streamed diff, else the content a write tool will create. */
  changesFor(toolCallId: string): FileChange[] {
    const record = this.calls.get(toolCallId);
    if (!record) return [];
    if (record.changes.length > 0) return record.changes;
    const { path, text } = record.rawInput ?? {};
    return typeof path === 'string' && typeof text === 'string'
      ? [{ hasOldText: false, newText: text, oldText: '', path }]
      : [];
  }
}

/**
 * Shows the target file and the change in a V3 approval prompt. A request without `_meta.kiro`
 * (V2) or without a known change keeps the plain title, so the V2 prompt is unchanged.
 */
export function presentKiroPermission(
  request: ACPRequestPermissionRequest,
  memory: KiroToolCallMemory,
): ACPPermissionPresentation {
  const title = request.toolCall.title || 'ACP permission request';
  const plain: ACPPermissionPresentation = {
    description: title,
    toolName: request.toolCall.title || request.toolCall.kind || 'tool',
  };
  const kiro = asRecord(request._meta?.kiro);
  if (!kiro) return plain;

  const hasPersistent = request.options.some(
    option => option.kind === 'allow_always' || option.kind === 'reject_always',
  );
  const decisionReason = hasPersistent ? { decisionReason: t('chat.approval.persistHint') } : {};

  const toolCallIds = Array.isArray(kiro.files)
    ? kiro.files.flatMap(file => {
      const id = asRecord(file)?.toolCallId;
      return typeof id === 'string' ? [id] : [];
    })
    : [request.toolCall.toolCallId];
  const changes = toolCallIds.flatMap(id => memory.changesFor(id));
  if (changes.length === 0) return { ...plain, ...decisionReason };

  return {
    ...plain,
    ...decisionReason,
    description: renderChanges(changes),
    descriptionPreformatted: true,
  };
}

function renderChanges(changes: readonly FileChange[]): string {
  const lines = changes.flatMap(change => [
    change.path,
    ...(change.hasOldText ? [] : [t('chat.approval.diffNewContentOnly')]),
    ...(diffFromReplacements([{ newText: change.newText, oldText: change.oldText }], change.path)?.diffLines ?? [])
      .map(line => `${line.type === 'insert' ? '+' : line.type === 'delete' ? '-' : ' '} ${line.text}`),
  ]);
  if (lines.length <= MAX_DESCRIPTION_LINES) return lines.join('\n');
  return [
    ...lines.slice(0, MAX_DESCRIPTION_LINES),
    t('chat.approval.diffMoreLines', { count: String(lines.length - MAX_DESCRIPTION_LINES) }),
  ].join('\n');
}

function readDiffContent(content: unknown): FileChange[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap(entry => {
    const value = asRecord(entry);
    if (value?.type !== 'diff' || typeof value.path !== 'string' || typeof value.newText !== 'string') return [];
    return [{
      hasOldText: typeof value.oldText === 'string',
      newText: value.newText,
      oldText: typeof value.oldText === 'string' ? value.oldText : '',
      path: value.path.replace(/^file:\/\//, ''),
    }];
  });
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
