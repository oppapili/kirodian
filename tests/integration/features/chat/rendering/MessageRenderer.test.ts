import '@/providers';

import { createMockEl, type MockEl } from '@test/helpers/MockElement';
import { partialMock } from '@test/helpers/partialMock';
import { Component, Menu } from 'obsidian';
import type { Mock } from 'vitest';

import {
  TOOL_APPLY_PATCH,
} from '@/core/tools/toolNames';

// Kiro lifecycle subagent tool names (the only provider registered after the
// claude managed-agent protocol was removed). Spawn tool is `subagent`; its
// output/wait sibling is `task_output`. See
// src/providers/kiro/normalization/kiroLifecycleToolNames.ts.
const KIRO_SPAWN_TOOL = 'subagent';
const KIRO_OUTPUT_TOOL = 'task_output';
import type { ChatMessage, ImageAttachment } from '@/core/types';
import type { ChatFeatureHost } from '@/features/chat/ChatFeatureHost';
import { renderCitationGroup } from '@/features/chat/rendering/CitationRenderer';
import { MessageRenderer } from '@/features/chat/rendering/MessageRenderer';
import { renderStoredThinkingBlock } from '@/features/chat/rendering/ThinkingBlockRenderer';
import { renderStoredToolCall } from '@/features/chat/rendering/tools/ToolCallRenderer';
import { renderStoredWriteEdit } from '@/features/chat/rendering/tools/WriteEditRenderer';
import { renderStoredAsyncSubagent, renderStoredSubagent } from '@/features/chat/subagents/SubagentRenderer';

vi.mock('@/features/chat/subagents/SubagentRenderer', () => ({
  renderStoredAsyncSubagent: vi.fn().mockReturnValue({ wrapperEl: {}, cleanup: vi.fn() }),
  renderStoredSubagent: vi.fn(),
}));
vi.mock('@/features/chat/rendering/ThinkingBlockRenderer', () => ({
  renderStoredThinkingBlock: vi.fn(),
}));
vi.mock('@/features/chat/rendering/CitationRenderer', () => ({
  renderCitationGroup: vi.fn((parent: HTMLElement) => parent.createDiv()),
}));
vi.mock('@/features/chat/rendering/tools/ToolCallRenderer', () => ({
  renderStoredToolCall: vi.fn(),
}));
vi.mock('@/features/chat/rendering/tools/WriteEditRenderer', () => ({
  renderStoredWriteEdit: vi.fn(),
}));
vi.mock('@/utils/imageEmbed', () => ({
  replaceImageEmbedsWithHTML: vi.fn().mockImplementation((md: string) => md),
}));
vi.mock('@/utils/fileLink', () => ({
  processFileLinks: vi.fn(),
  registerFileLinkHandler: vi.fn().mockImplementation(() => vi.fn()),
}));

interface MockMenuInstance {
  items: Array<{ title: string; clickHandler: (() => void) | null }>;
  showAtMouseEvent: Mock;
  showAtPosition: Mock;
}

function menuInstances() {
  return (Menu as typeof Menu & { instances: MockMenuInstance[] }).instances;
}

function createMockComponent() {
  return new Component();
}

function mockCapabilities(providerId: 'kiro' = 'kiro') {
  return () => ({
    providerId,
    supportsEphemeralSessions: false,
    supportsNativeHistory: false,
    supportsRewind: true,
    supportsFork: true,
    supportsProviderCommands: true,
    supportsImageAttachments: true,
    reasoningControl: 'effort' as const,
  });
}

function createRenderer(
  messagesEl?: MockEl,
  providerId: 'kiro' = 'kiro',
  settings: Record<string, unknown> = {},
) {
  const el = messagesEl ?? createMockEl();
  const comp = createMockComponent();
  const plugin = {
    app: { keymap: { pushScope: () => {}, popScope: () => {} } },
    settings: { mediaFolder: '', ...settings },
  };
  return {
    renderer: new MessageRenderer(
      partialMock<ChatFeatureHost>(plugin),
      comp,
      el,
      undefined,
      undefined,
      mockCapabilities(providerId),
    ),
    messagesEl: el,
  };
}

describe('MessageRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    menuInstances().length = 0;
  });

  // ============================================
  // renderMessages
  // ============================================

  it('renders welcome element and calls renderStoredMessage for each message', () => {
    const messagesEl = createMockEl();
    const emptySpy = vi.spyOn(messagesEl, 'empty');
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(partialMock<ChatFeatureHost>({}), mockComponent, messagesEl);
    const renderStoredSpy = vi.spyOn(renderer, 'renderStoredMessage').mockImplementation(() => {});

    const messages: ChatMessage[] = [
      { id: 'm1', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [], contentBlocks: [] },
    ];

    const welcomeEl = renderer.renderMessages(messages, () => 'Hello');

    expect(emptySpy).toHaveBeenCalled();
    expect(renderStoredSpy).toHaveBeenCalledTimes(1);
    expect(welcomeEl.hasClass('claudian-welcome')).toBe(true);
    expect(welcomeEl.children[0].hasClass('claudian-welcome-brand')).toBe(true);
    expect(welcomeEl.children[0].textContent).toBe('Kirodian');
    expect(welcomeEl.children[1].textContent).toBe('Hello');
  });

  it('renders empty messages list with just welcome element', () => {
    const { renderer } = createRenderer();
    const renderStoredSpy = vi.spyOn(renderer, 'renderStoredMessage').mockImplementation(() => {});

    const welcomeEl = renderer.renderMessages([], () => 'Welcome!');

    expect(renderStoredSpy).not.toHaveBeenCalled();
    expect(welcomeEl.hasClass('claudian-welcome')).toBe(true);
  });

  // ============================================
  // renderStoredMessage
  // ============================================

  it('renders interrupt messages with interrupt styling instead of user bubble', () => {
    const messagesEl = createMockEl();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(partialMock<ChatFeatureHost>({}), mockComponent, messagesEl);

    const interruptMsg: ChatMessage = {
      id: 'interrupt-1',
      role: 'user',
      content: '[Request interrupted by user]',
      timestamp: Date.now(),
      isInterrupt: true,
    };

    renderer.renderStoredMessage(interruptMsg);

    // Should create assistant-style message with interrupt content
    expect(messagesEl.children.length).toBe(1);
    const msgEl = messagesEl.children[0];
    expect(msgEl.hasClass('claudian-message-assistant')).toBe(true);
    // Check the content contains interrupt styling
    const contentEl = msgEl.children[0];
    const textEl = contentEl.children[0];
    const interruptedEl = textEl.children[0];
    expect(interruptedEl.hasClass('claudian-interrupted')).toBe(true);
    expect(interruptedEl.textContent).toBe('Interrupted');
  });

  it('renders interrupted assistant message with content + interrupt indicator', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const interruptMsg: ChatMessage = {
      id: 'interrupt-1',
      role: 'assistant',
      content: 'Starting to work on the feature...',
      timestamp: Date.now(),
      isInterrupt: true,
      contentBlocks: [{ type: 'text', content: 'Starting to work on the feature...' }],
    };

    renderer.renderStoredMessage(interruptMsg);

    // Should create an assistant message (not a bare interrupt marker)
    expect(messagesEl.children.length).toBe(1);
    const msgEl = messagesEl.children[0];
    expect(msgEl.hasClass('claudian-message-assistant')).toBe(true);

    // The content div should have both content rendering and an interrupt indicator.
    // The interrupt label renders as a `.claudian-interrupted` span appended via
    // appendInterruptLabel into its own text block.
    const contentEl = msgEl.children[0];
    const interruptedEl = contentEl.querySelector('.claudian-interrupted')!;
    expect(interruptedEl).not.toBeNull();
    expect(interruptedEl.textContent).toBe('Interrupted');
  });

  it('renders timestamps when the setting is enabled', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl, 'kiro', { showMessageTimestamps: true });
    const timestamp = new Date('2026-08-12T10:30:00Z').getTime();

    renderer.renderStoredMessage({
      id: 'timed-user',
      role: 'user',
      content: 'Hello',
      timestamp,
    });

    const msgEl = messagesEl.children[0];
    const timestampEl = msgEl.querySelector('.claudian-message-timestamp');
    expect(timestampEl).toBeTruthy();
    expect(timestampEl?.textContent).toBe(new Date(timestamp).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }));
    expect(timestampEl?.getAttribute('aria-label')).toBe(new Date(timestamp).toLocaleString(undefined, { hourCycle: 'h23' }));
  });

  it('does not render timestamps when the setting is disabled', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl, 'kiro', { showMessageTimestamps: false });

    renderer.renderStoredMessage({
      id: 'untimed-user',
      role: 'user',
      content: 'Hello',
      timestamp: Date.now(),
    });

    const msgEl = messagesEl.children[0];
    expect(msgEl.querySelector('.claudian-message-timestamp')).toBeNull();
  });

  it('renders persisted citation content blocks', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl, 'kiro');
    const citations = {
      kind: 'memory' as const,
      entries: [{
        path: 'MEMORY.md',
        lineStart: 10,
        lineEnd: 12,
        note: 'Used project conventions',
      }],
    };

    renderer.renderStoredMessage({
      id: 'assistant-citations',
      role: 'assistant',
      content: 'Answer',
      timestamp: Date.now(),
      contentBlocks: [
        { type: 'text', content: 'Answer' },
        { type: 'citations', citations },
      ],
    });

    expect(renderCitationGroup).toHaveBeenCalledWith(expect.anything(), citations);
  });

  it('renders bare interrupt marker for empty interrupted assistant message', () => {
    const messagesEl = createMockEl();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(partialMock<ChatFeatureHost>({}), mockComponent, messagesEl);

    const interruptMsg: ChatMessage = {
      id: 'interrupt-2',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      isInterrupt: true,
    };

    renderer.renderStoredMessage(interruptMsg);

    // Should create a bare interrupt marker (same as Claude-style)
    expect(messagesEl.children.length).toBe(1);
    const msgEl = messagesEl.children[0];
    expect(msgEl.hasClass('claudian-message-assistant')).toBe(true);
    const contentEl = msgEl.children[0];
    const textEl = contentEl.children[0];
    expect(textEl.children[0].hasClass('claudian-interrupted')).toBe(true);
  });

  it('skips rebuilt context messages', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const msg: ChatMessage = {
      id: 'rebuilt-1',
      role: 'user',
      content: 'rebuilt context',
      timestamp: Date.now(),
      isRebuiltContext: true,
    };

    renderer.renderStoredMessage(msg);

    expect(messagesEl.children.length).toBe(0);
  });

  it('renders user message with text content', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'Hello world',
      timestamp: Date.now(),
    };

    renderer.renderStoredMessage(msg);

    expect(messagesEl.children.length).toBe(1);
    const msgEl = messagesEl.children[0];
    expect(msgEl.hasClass('claudian-message-user')).toBe(true);
  });

  it('renders user message with displayContent instead of content', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'full prompt with context',
      displayContent: 'user input only',
      timestamp: Date.now(),
    };

    renderer.renderStoredMessage(msg);

    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'user input only');
  });

  it('renders extracted user display content when stored message has hidden XML context', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'Explain this\n\n<current_note>\nnotes/test.md\n</current_note>',
      timestamp: Date.now(),
    };

    renderer.renderStoredMessage(msg);

    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Explain this');
  });

  it('skips empty user message bubble (image-only)', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: '',
      timestamp: Date.now(),
      images: [{ id: 'img-1', name: 'img.png', mediaType: 'image/png', data: 'abc', size: 100, source: 'paste' as const }],
    };

    renderer.renderStoredMessage(msg);

    // Images should still be rendered, but no message bubble
    expect(messagesEl.querySelector('.claudian-message-image')?.children[0]).not.toBeNull();
    // Only the images container, no message bubble
    const bubbles = messagesEl.children.filter(
      c => c.hasClass('claudian-message')
    );
    expect(bubbles.length).toBe(0);
  });

  it('renders user message with images above bubble', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const images: ImageAttachment[] = [
      { id: 'img-1', name: 'photo.png', mediaType: 'image/png', data: 'base64data', size: 200, source: 'file' },
    ];

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'Check this image',
      timestamp: Date.now(),
      images,
    };

    renderer.renderStoredMessage(msg);

    expect(messagesEl.querySelector('.claudian-message-image')?.children[0]?.getAttribute('src')).toBe('data:image/png;base64,base64data');
  });

  it('adds rewind but not fork for a completed first user message', () => {
    const messagesEl = createMockEl();
    const rewindCallback = vi.fn().mockResolvedValue(undefined);
    const forkCallback = vi.fn().mockResolvedValue(undefined);
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({ app: {}, settings: { mediaFolder: '' } }),
      createMockComponent(),
      messagesEl,
      rewindCallback,
      forkCallback,
      mockCapabilities(),
    );
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const allMessages: ChatMessage[] = [
      { id: 'u1', role: 'user', content: 'hello', timestamp: 1, userMessageId: 'user-u' },
      { id: 'a1', role: 'assistant', content: 'response', timestamp: 2, assistantMessageId: 'resp-a' },
    ];

    renderer.renderStoredMessage(allMessages[0], allMessages, 0);

    expect(messagesEl.querySelector('.claudian-message-rewind-btn')).not.toBeNull();
    expect(messagesEl.querySelector('.claudian-message-fork-btn')).toBeNull();
  });

  it('does not add a rewind button when stored render is called without context', () => {
    const messagesEl = createMockEl();
    const rewindCallback = vi.fn().mockResolvedValue(undefined);
    const renderer = new MessageRenderer(partialMock<ChatFeatureHost>({ app: {}, settings: { mediaFolder: '' } }), createMockComponent(), messagesEl, rewindCallback, undefined, mockCapabilities());
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'hello',
      timestamp: 1,
      userMessageId: 'user-u',
    };

    renderer.renderStoredMessage(msg);

    expect(messagesEl.querySelector('.claudian-message-rewind-btn')).toBeNull();
  });

  it('offers only the code and conversation rewind when the provider cannot rewind the conversation alone', () => {
    const messagesEl = createMockEl();
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({ app: {}, settings: { mediaFolder: '' } }),
      createMockComponent(),
      messagesEl,
      vi.fn().mockResolvedValue(undefined),
      undefined,
      () => ({ ...mockCapabilities()(), supportsConversationOnlyRewind: false }),
    );
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    const userMsg: ChatMessage = { id: 'u1', role: 'user', content: 'hello', timestamp: 2, userMessageId: 'user-u' };
    renderer.addMessage(userMsg);
    const allMessages: ChatMessage[] = [
      { id: 'a1', role: 'assistant', content: '', timestamp: 1, assistantMessageId: 'prev-a' },
      userMsg,
      { id: 'a2', role: 'assistant', content: '', timestamp: 3, assistantMessageId: 'resp-a' },
    ];
    renderer.refreshActionButtons(userMsg, allMessages, 1);

    messagesEl.querySelector('.claudian-message-rewind-btn')!.dispatchEvent({
      detail: 1,
      stopPropagation: vi.fn(),
      type: 'click',
    });

    expect(menuInstances()[0].items.map(item => item.title)).toEqual(['Rewind code + conversation']);
  });

  it('positions the rewind menu for pointer and keyboard activation', async () => {
    const messagesEl = createMockEl();
    const rewindCallback = vi.fn().mockResolvedValue(undefined);
    const renderer = new MessageRenderer(partialMock<ChatFeatureHost>({ app: {}, settings: { mediaFolder: '' } }), createMockComponent(), messagesEl, rewindCallback, undefined, mockCapabilities());
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const userMsg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'hello',
      timestamp: 2,
      userMessageId: 'user-u',
    };
    renderer.addMessage(userMsg);

    const allMessages: ChatMessage[] = [
      { id: 'a1', role: 'assistant', content: '', timestamp: 1, assistantMessageId: 'prev-a' },
      userMsg,
      { id: 'a2', role: 'assistant', content: '', timestamp: 3, assistantMessageId: 'resp-a' },
    ];

    renderer.refreshActionButtons(userMsg, allMessages, 1);

    const btn = messagesEl.querySelector('.claudian-message-rewind-btn');
    expect(btn).not.toBeNull();

    const pointerEvent = {
      detail: 1,
      stopPropagation: vi.fn(),
      type: 'click',
    };
    btn!.dispatchEvent(pointerEvent);
    const menu = menuInstances()[0];
    expect(menu.showAtMouseEvent).toHaveBeenCalledWith(pointerEvent);
    expect(menu.items.map(item => item.title)).toEqual([
      'Rewind conversation only',
      'Rewind code + conversation',
    ]);

    menu.items[0].clickHandler?.();
    await Promise.resolve();

    expect(rewindCallback).toHaveBeenCalledWith('u1', 'conversation');

    btn!.getBoundingClientRect = vi.fn().mockReturnValue({ bottom: 48, left: 24 });
    btn!.dispatchEvent({
      detail: 0,
      stopPropagation: vi.fn(),
      type: 'click',
    });

    const keyboardMenu = menuInstances()[1];
    expect(keyboardMenu.showAtPosition).toHaveBeenCalledWith(
      { x: 24, y: 48 },
      btn!.ownerDocument,
    );
    expect(keyboardMenu.showAtMouseEvent).not.toHaveBeenCalled();
  });

  it('refreshes rewind but not fork for a streamed first user message', () => {
    const messagesEl = createMockEl();
    const rewindCallback = vi.fn().mockResolvedValue(undefined);
    const forkCallback = vi.fn().mockResolvedValue(undefined);
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({ app: {}, settings: { mediaFolder: '' } }),
      createMockComponent(),
      messagesEl,
      rewindCallback,
      forkCallback,
      mockCapabilities(),
    );
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const userMsg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'hello',
      timestamp: 1,
      userMessageId: 'user-u',
    };
    renderer.addMessage(userMsg);

    renderer.refreshActionButtons(userMsg, [
      userMsg,
      { id: 'a1', role: 'assistant', content: 'response', timestamp: 2, assistantMessageId: 'resp-a' },
    ], 0);

    expect(messagesEl.querySelector('.claudian-message-rewind-btn')).not.toBeNull();
    expect(messagesEl.querySelector('.claudian-message-fork-btn')).toBeNull();
  });

  // ============================================
  // renderAssistantContent
  // ============================================

  it('renders assistant content blocks using specialized renderers', () => {
    const messagesEl = createMockEl();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({}), mockComponent, messagesEl, undefined, undefined, mockCapabilities(),
    );
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'todo', name: 'TodoWrite', input: { items: [] }, status: 'completed' },
        { id: 'edit', name: 'Edit', input: { file_path: 'notes/test.md' }, status: 'completed' },
        { id: 'read', name: 'Read', input: { file_path: 'notes/test.md' }, status: 'completed' },
        // Async kiro subagent: background spawn carrying a task_id, resolved by a
        // matching task_output sibling.
        {
          id: 'sub-1',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Async subagent', task_id: 'task-async', run_in_background: true },
          status: 'completed',
        },
        {
          id: 'sub-1-out',
          name: KIRO_OUTPUT_TOOL,
          input: { task_id: 'task-async' },
          status: 'completed',
          result: '{"task_id":"task-async","status":"completed","output":"Async done"}',
        },
        // Sync kiro subagent: foreground spawn completes in place.
        {
          id: 'sub-2',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Sync subagent' },
          status: 'completed',
          result: 'Sync done',
        },
      ],
      contentBlocks: [
        { type: 'thinking', content: 'thinking', durationSeconds: 2 },
        { type: 'text', content: 'Text block' },
        { type: 'tool_use', toolId: 'todo' },
        { type: 'tool_use', toolId: 'edit' },
        { type: 'tool_use', toolId: 'read' },
        { type: 'tool_use', toolId: 'sub-1' },
        { type: 'tool_use', toolId: 'sub-1-out' },
        { type: 'tool_use', toolId: 'sub-2' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredThinkingBlock).toHaveBeenCalled();
    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Text block');
    expect(renderStoredToolCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'todo', name: 'TodoWrite' }),
      expect.objectContaining({ initiallyExpanded: false }),
    );
    expect(renderStoredWriteEdit).toHaveBeenCalled();
    expect(renderStoredToolCall).toHaveBeenCalled();
    expect(renderStoredAsyncSubagent).toHaveBeenCalled();
    expect(renderStoredSubagent).toHaveBeenCalled();
  });

  it('passes collapsed file-edit default to stored Write/Edit renderer', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const msg: ChatMessage = {
      id: 'm-write-default',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'edit-1', name: 'Edit', input: { file_path: 'notes/test.md' }, status: 'completed' },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'edit-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredWriteEdit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'edit-1', name: 'Edit' }),
      expect.objectContaining({ initiallyExpanded: false }),
    );
  });

  it('passes expanded file-edit default to stored Write/Edit renderer', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl, 'kiro', { expandFileEditsByDefault: true });

    const msg: ChatMessage = {
      id: 'm-write-expanded',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'write-1', name: 'Write', input: { file_path: 'notes/test.md' }, status: 'completed' },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'write-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredWriteEdit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'write-1', name: 'Write' }),
      expect.objectContaining({ initiallyExpanded: true }),
    );
  });

  it('skips empty or whitespace-only text blocks', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      contentBlocks: [
        { type: 'text', content: '' },
        { type: 'text', content: '   ' },
        { type: 'text', content: 'Real content' },
      ],
    };

    renderer.renderStoredMessage(msg);

    // Only the non-empty text block should trigger renderContent
    expect(renderContentSpy).toHaveBeenCalledTimes(1);
    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Real content');
  });

  it('passes expanded file-edit default to stored apply_patch renderer', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl, 'kiro', { expandFileEditsByDefault: true });

    const msg: ChatMessage = {
      id: 'm-apply-patch-expanded',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        {
          id: 'patch-1',
          name: TOOL_APPLY_PATCH,
          input: { changes: [{ path: 'src/main.ts', kind: 'update' }] },
          status: 'completed',
          result: 'Applied patch',
        },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'patch-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredToolCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'patch-1', name: TOOL_APPLY_PATCH }),
      expect.objectContaining({ initiallyExpanded: true }),
    );
  });

  it('renders fallback content for old conversations without contentBlocks', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);
    const addCopySpy = vi.spyOn(renderer, 'addTextCopyButton').mockImplementation(() => {});

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: 'Legacy response text',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'read-1', name: 'Read', input: { file_path: 'test.md' }, status: 'completed' },
      ],
    };

    renderer.renderStoredMessage(msg);

    // Should render content text
    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Legacy response text');
    // Should add copy button for fallback text
    expect(addCopySpy).toHaveBeenCalledWith(expect.anything(), 'Legacy response text');
    // Should render tool call
    expect(renderStoredToolCall).toHaveBeenCalled();
  });

  it('renders unreferenced tool calls when contentBlocks miss tool_use blocks', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    (renderStoredToolCall as Mock).mockClear();

    const msg: ChatMessage = {
      id: 'm-unreferenced-tool',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'read-1', name: 'Read', input: { file_path: 'a.md' }, status: 'completed' },
      ],
      contentBlocks: [
        { type: 'text', content: 'Only text block persisted' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'Only text block persisted');
    expect(renderStoredToolCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'read-1', name: 'Read' }),
      expect.objectContaining({ initiallyExpanded: false }),
    );
  });

  it('renders Task tool calls as subagents for backward compatibility', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    (renderStoredSubagent as Mock).mockClear();

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        {
          id: 'task-1',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Run tests' },
          status: 'completed',
          result: 'All passed',
        },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'task-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredSubagent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 'task-1',
        description: 'Run tests',
        status: 'completed',
        result: 'All passed',
      })
    );
  });

  it('renders Task tool as async subagent when linked subagent mode is async', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    (renderStoredAsyncSubagent as Mock).mockClear();
    (renderStoredSubagent as Mock).mockClear();

    const msg: ChatMessage = {
      id: 'm-task-async',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        {
          id: 'task-async-1',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Background task', task_id: 'bg-1', run_in_background: true },
          status: 'completed',
        },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'task-async-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredAsyncSubagent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 'task-async-1',
        mode: 'async',
        asyncStatus: 'running',
      })
    );
    expect(renderStoredSubagent).not.toHaveBeenCalled();
  });

  // Note: the claude "subagent" content-block mode-hint path is managed-agent
  // specific and never fires under kiro's lifecycle protocol. Kiro derives async
  // vs sync from the spawn tool's run_in_background input, covered by the async
  // test above.

  // ============================================
  // Output-tool skipping (lifecycle wait/output tools)
  // ============================================

  it('should skip subagent output tool calls (internal lifecycle communication)', () => {
    const messagesEl = createMockEl();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({}), mockComponent, messagesEl, undefined, undefined, mockCapabilities(),
    );

    (renderStoredToolCall as Mock).mockClear();

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        // The spawn sibling establishes ownership of task_id 'abc', so the
        // output tool is folded into the subagent card and not rendered as a
        // standalone tool call.
        {
          id: 'spawn-1',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Background task', task_id: 'abc', run_in_background: true },
          status: 'completed',
        },
        { id: 'agent-output-1', name: KIRO_OUTPUT_TOOL, input: { task_id: 'abc', block: true }, status: 'completed' },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'agent-output-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredToolCall).not.toHaveBeenCalled();
  });

  it('should render other tool calls but skip TaskOutput when mixed', () => {
    const messagesEl = createMockEl();
    const mockComponent = createMockComponent();
    const renderer = new MessageRenderer(
      partialMock<ChatFeatureHost>({}), mockComponent, messagesEl, undefined, undefined, mockCapabilities(),
    );

    (renderStoredToolCall as Mock).mockClear();

    const msg: ChatMessage = {
      id: 'm1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      toolCalls: [
        { id: 'read-1', name: 'Read', input: { file_path: 'test.md' }, status: 'completed' },
        {
          id: 'spawn-1',
          name: KIRO_SPAWN_TOOL,
          input: { description: 'Background task', task_id: 'abc', run_in_background: true },
          status: 'completed',
        },
        { id: 'agent-output-1', name: KIRO_OUTPUT_TOOL, input: { task_id: 'abc' }, status: 'completed' },
        { id: 'grep-1', name: 'Grep', input: { pattern: 'test' }, status: 'completed' },
      ],
      contentBlocks: [
        { type: 'tool_use', toolId: 'read-1' },
        { type: 'tool_use', toolId: 'agent-output-1' },
        { type: 'tool_use', toolId: 'grep-1' },
      ],
    };

    renderer.renderStoredMessage(msg);

    expect(renderStoredToolCall).toHaveBeenCalledTimes(2);
    expect(renderStoredToolCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'read-1', name: 'Read' }),
      expect.objectContaining({ initiallyExpanded: false }),
    );
    expect(renderStoredToolCall).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'grep-1', name: 'Grep' }),
      expect.objectContaining({ initiallyExpanded: false }),
    );
  });

  // ============================================
  // addMessage (streaming)
  // ============================================

  it('addMessage creates user message bubble with text', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'Hello',
      timestamp: Date.now(),
    };

    const msgEl = renderer.addMessage(msg);

    expect(msgEl.hasClass('claudian-message-user')).toBe(true);
  });

  it('addMessage stores a truncated first-line table-of-contents title for user messages', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: `${'x'.repeat(90)}\nsecond line`,
      timestamp: Date.now(),
    };

    const msgEl = renderer.addMessage(msg);

    expect(msgEl.getAttribute('data-toc-title')).toBe(`${'x'.repeat(77)}...`);
  });

  it('addMessage renders images for user messages', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const images: ImageAttachment[] = [
      { id: 'img-1', name: 'photo.png', mediaType: 'image/png', data: 'base64data', size: 200, source: 'file' },
    ];

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'Look at this',
      timestamp: Date.now(),
      images,
    };

    renderer.addMessage(msg);

    expect(messagesEl.querySelector('.claudian-message-image')?.children[0]?.getAttribute('src')).toBe('data:image/png;base64,base64data');
  });

  it('addMessage skips empty bubble for image-only user messages', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const scrollSpy = vi.spyOn(renderer, 'scrollToBottom').mockImplementation(() => {});

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: '',
      timestamp: Date.now(),
      images: [{ id: 'img-1', name: 'img.png', mediaType: 'image/png', data: 'abc', size: 100, source: 'paste' as const }],
    };

    const result = renderer.addMessage(msg);

    // Should still return an element (last child or messagesEl)
    expect(result).toBeDefined();
    expect(scrollSpy).toHaveBeenCalled();
  });

  it('addMessage creates assistant message element without user-specific rendering', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const msg: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
    };

    const msgEl = renderer.addMessage(msg);

    expect(msgEl.hasClass('claudian-message-assistant')).toBe(true);
  });

  // ============================================
  // Image rendering
  // ============================================

  it('renders every image attachment', () => {
    const containerEl = createMockEl();
    const { renderer } = createRenderer(containerEl);

    const images: ImageAttachment[] = [
      { id: 'img-1', name: 'photo.png', mediaType: 'image/png', data: 'base64data1', size: 200, source: 'file' },
      { id: 'img-2', name: 'avatar.jpg', mediaType: 'image/jpeg', data: 'base64data2', size: 300, source: 'file' },
    ];

    renderer.addMessage({ id: 'image-message', role: 'user', content: '', timestamp: Date.now(), images });

    // Should create images container with 2 image wrappers
    expect(containerEl.children.length).toBe(1);
    const imagesContainer = containerEl.children[0];
    expect(imagesContainer.hasClass('claudian-message-images')).toBe(true);
    expect(imagesContainer.children.filter(child => child.hasClass('claudian-message-image'))).toHaveLength(2);
  });

  it('renders the attachment data URI', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);

    const image: ImageAttachment = {
      id: 'img-1',
      name: 'test.png',
      mediaType: 'image/png',
      data: 'abc123',
      size: 100,
      source: 'file',
    };

    renderer.addMessage({ id: 'image-message', role: 'user', content: '', timestamp: Date.now(), images: [image] });
    const imgEl = messagesEl.querySelector('.claudian-message-image')!.children[0];

    expect(imgEl.getAttribute('src')).toBe('data:image/png;base64,abc123');
  });

  // ============================================
  // Scroll utilities
  // ============================================

  it('scrollToBottom sets scrollTop to scrollHeight', () => {
    const messagesEl = createMockEl();
    messagesEl.scrollHeight = 1000;
    const { renderer } = createRenderer(messagesEl);

    renderer.scrollToBottom();

    expect(messagesEl.scrollTop).toBe(1000);
  });

  it('scrollToBottomIfNeeded scrolls when near bottom', () => {
    const messagesEl = createMockEl();
    messagesEl.scrollHeight = 1000;
    messagesEl.scrollTop = 950;
    Object.defineProperty(messagesEl, 'clientHeight', { value: 0, configurable: true });
    const { renderer } = createRenderer(messagesEl);

    // Mock requestAnimationFrame
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 0; });

    try {
      renderer.scrollToBottomIfNeeded();
      // Near bottom (1000 - 950 - 0 = 50, < 100 threshold) → scrolls
      expect(messagesEl.scrollTop).toBe(1000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('scrollToBottomIfNeeded does not scroll when far from bottom', () => {
    const messagesEl = createMockEl();
    messagesEl.scrollHeight = 1000;
    messagesEl.scrollTop = 100;
    Object.defineProperty(messagesEl, 'clientHeight', { value: 0, configurable: true });
    const { renderer } = createRenderer(messagesEl);

    const originalScrollTop = messagesEl.scrollTop;
    renderer.scrollToBottomIfNeeded();

    // scrollTop should not change (900 > 100 threshold)
    expect(messagesEl.scrollTop).toBe(originalScrollTop);
  });

  // ============================================
  // renderMessages (entry point)
  // ============================================

  it('renderMessages should store table-of-contents title from displayContent before content', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const messages: ChatMessage[] = [
      {
        id: 'u1',
        role: 'user',
        content: 'Expanded prompt that should not appear',
        displayContent: 'Visible slash command\nwith details',
        timestamp: Date.now(),
      },
    ];

    renderer.renderMessages(messages, () => 'Hello');

    const msgEl = messagesEl.querySelector('.claudian-message-user');
    expect(msgEl?.getAttribute('data-toc-title')).toBe('Visible slash command');
  });

  // ============================================
  // Agent tool rendering - error and running status
  // ============================================

  describe('Agent tool rendering - error and running status', () => {
    it('renders Agent tool with error status as subagent with status error', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);

      (renderStoredSubagent as Mock).mockClear();

      const msg: ChatMessage = {
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        toolCalls: [
          {
            id: 'task-err',
            name: KIRO_SPAWN_TOOL,
            input: { description: 'Failing task' },
            status: 'error',
            result: 'Something went wrong',
          },
        ],
        contentBlocks: [
          { type: 'tool_use', toolId: 'task-err' },
        ],
      };

      renderer.renderStoredMessage(msg);

      expect(renderStoredSubagent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: 'task-err',
          description: 'Failing task',
          status: 'error',
          result: 'Something went wrong',
        })
      );
    });

    it('renders Agent tool with running status (default case in switch)', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);

      (renderStoredSubagent as Mock).mockClear();

      const msg: ChatMessage = {
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        toolCalls: [
          {
            id: 'task-run',
            name: KIRO_SPAWN_TOOL,
            input: { description: 'Running task' },
            status: 'running',
          },
        ],
        contentBlocks: [
          { type: 'tool_use', toolId: 'task-run' },
        ],
      };

      renderer.renderStoredMessage(msg);

      expect(renderStoredSubagent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: 'task-run',
          description: 'Running task',
          status: 'running',
        })
      );
    });

    it('renders Agent tool with no description using the fallback label', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);

      (renderStoredSubagent as Mock).mockClear();

      const msg: ChatMessage = {
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        toolCalls: [
          {
            id: 'task-no-desc',
            name: KIRO_SPAWN_TOOL,
            input: {},
            status: 'completed',
            result: 'Done',
          },
        ],
        contentBlocks: [
          { type: 'tool_use', toolId: 'task-no-desc' },
        ],
      };

      renderer.renderStoredMessage(msg);

      expect(renderStoredSubagent).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: 'task-no-desc',
          description: 'Kiro subagent',
          status: 'completed',
        })
      );
    });
  });

  // ============================================
  // Image previews
  // ============================================

  describe('message image previews', () => {
    it('opens the preview from a native named button and closes it on disposal', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);
      const image: ImageAttachment = {
        id: 'img-1', name: 'photo.png', mediaType: 'image/png', data: 'base64data', size: 200, source: 'file',
      };
      renderer.addMessage({ id: 'u1', role: 'user', content: '', timestamp: Date.now(), images: [image] });

      const previewButton = messagesEl.querySelector('.claudian-message-image')!;
      const imgEl = previewButton.children[0];
      expect(previewButton.tagName).toBe('BUTTON');
      expect(previewButton.getAttribute('type')).toBe('button');
      expect(previewButton.getAttribute('aria-label')).toBe('Preview photo.png');
      expect(imgEl.tagName).toBe('IMG');
      expect(imgEl.getAttribute('alt')).toBe('photo.png');
      expect(imgEl.getAttribute('src')).toBe('data:image/png;base64,base64data');

      const overlayEl = createMockEl();
      const removeOverlay = vi.spyOn(overlayEl, 'remove');
      const mockBody = { createDiv: vi.fn().mockReturnValue(overlayEl) };
      vi.stubGlobal('document', { body: mockBody, addEventListener: vi.fn(), removeEventListener: vi.fn() });
      try {
        previewButton.click();
        expect(mockBody.createDiv).toHaveBeenCalledWith({ cls: 'claudian-image-modal-overlay' });

        renderer.dispose();
        previewButton.click();

        expect(removeOverlay).toHaveBeenCalledTimes(1);
        expect(mockBody.createDiv).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // ============================================
  // addMessage - displayContent for user messages
  // ============================================

  it('addMessage renders displayContent instead of content when available', () => {
    const messagesEl = createMockEl();
    const { renderer } = createRenderer(messagesEl);
    const renderContentSpy = vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

    const msg: ChatMessage = {
      id: 'u1',
      role: 'user',
      content: 'full prompt with context',
      displayContent: 'user input only',
      timestamp: Date.now(),
    };

    renderer.addMessage(msg);

    expect(renderContentSpy).toHaveBeenCalledWith(expect.anything(), 'user input only');
  });

  // ============================================
  // renderStoredThinkingBlock - durationSeconds parameter
  // ============================================

  describe('renderStoredThinkingBlock - durationSeconds parameter', () => {
    it('should pass durationSeconds to renderStoredThinkingBlock', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);
      vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

      (renderStoredThinkingBlock as Mock).mockClear();

      const msg: ChatMessage = {
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        contentBlocks: [
          { type: 'thinking', content: 'deep thought', durationSeconds: 42 },
        ],
      };

      renderer.renderStoredMessage(msg);

      expect(renderStoredThinkingBlock).toHaveBeenCalledWith(
        expect.anything(),
        'deep thought',
        42,
        expect.any(Function)
      );
    });

    it('should pass undefined durationSeconds when not set', () => {
      const messagesEl = createMockEl();
      const { renderer } = createRenderer(messagesEl);
      vi.spyOn(renderer, 'renderContent').mockResolvedValue(undefined);

      (renderStoredThinkingBlock as Mock).mockClear();

      const msg: ChatMessage = {
        id: 'm1',
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        contentBlocks: [
          { type: 'thinking', content: 'thought without duration' },
        ],
      };

      renderer.renderStoredMessage(msg);

      expect(renderStoredThinkingBlock).toHaveBeenCalledWith(
        expect.anything(),
        'thought without duration',
        undefined,
        expect.any(Function)
      );
    });
  });
});
