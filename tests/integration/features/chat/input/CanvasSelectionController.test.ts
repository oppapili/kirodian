// @vitest-environment jsdom
import { vaultFile } from '@test/helpers/vaultEntries';
import { fireEvent, within } from '@testing-library/dom';
import { App, ItemView, WorkspaceLeaf } from 'obsidian';

import { ComposerContextTray } from '@/features/chat/composer/ComposerContextTray';
import { CanvasSelectionController } from '@/features/chat/input/CanvasSelectionController';
import { ComposerSelections } from '@/features/chat/input/ComposerSelections';

class CanvasView extends ItemView {
  canvas: { selection: Set<{ id: string }> };
  file: { path: string };
  constructor(path: string, ids: string[]) {
    super(null as unknown as WorkspaceLeaf);
    this.file = { path };
    this.canvas = { selection: new Set(ids.map(id => ({ id }))) };
  }
  getViewType() { return 'canvas'; }
  getDisplayText() { return this.file.path; }
}

/** The selection runs under the tab's shared poll cadence; the other sources stay idle. */
let polling: ComposerSelections | null = null;
function startPolling(source: CanvasSelectionController): ComposerSelections {
  const idle = { clear: vi.fn(), getContext: () => null, poll: vi.fn(), start: vi.fn(), stop: vi.fn() };
  polling = new ComposerSelections({ editor: idle, browser: idle, canvas: source });
  polling.start();
  return polling;
}
function stopPolling(): void {
  polling?.stop();
  polling = null;
}

describe('CanvasSelectionController', () => {
  let controller: CanvasSelectionController;
  let app: App;
  let contextTray: ComposerContextTray;
  let trayEl: HTMLElement;
  let inputEl: HTMLTextAreaElement;
  let canvasView: CanvasView;

  beforeEach(() => {
    vi.useFakeTimers();

    trayEl = document.body.createDiv();
    contextTray = new ComposerContextTray(trayEl);
    vi.spyOn(contextTray, 'setItems');
    vi.spyOn(contextTray, 'clearItems');
    inputEl = document.body.createEl('textarea', { attr: { 'aria-label': 'Message' } });
    canvasView = new CanvasView('my-canvas.canvas', ['abc123', 'def456']);
    app = new App();
    app.workspace.getMostRecentLeaf = vi.fn().mockReturnValue({ view: canvasView });
    vi.mocked(app.workspace.getLeavesOfType).mockReturnValue([Object.assign(new WorkspaceLeaf(), { view: canvasView })]);
    controller = new CanvasSelectionController(app, contextTray, inputEl);
  });

  afterEach(() => {
    stopPolling();
    vi.useRealTimers();
    contextTray.destroy();
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('captures canvas selection and updates indicator', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);

    expect(controller.hasSelection()).toBe(true);
    expect(controller.getContext()).toEqual({
      canvasPath: 'my-canvas.canvas',
      nodeIds: expect.arrayContaining(['abc123', 'def456']),
    });
    expect(contextTray.setItems).toHaveBeenLastCalledWith('canvas-selection', [
      expect.objectContaining({ label: '2 nodes selected' }),
    ]);
    expect(within(trayEl).getByRole('button', { name: 'Remove 2 nodes selected' })).toBeDefined();
  });

  it('shows node ID for single selection', () => {
    const singleNode = { id: 'single1' };
    canvasView.canvas.selection = new Set([singleNode]);

    startPolling(controller);
    vi.advanceTimersByTime(250);

    expect(controller.getContext()?.nodeIds).toEqual(['single1']);
    expect(contextTray.setItems).toHaveBeenLastCalledWith('canvas-selection', [
      expect.objectContaining({ label: '1 node selected' }),
    ]);
  });

  it('clears selection when no nodes selected and input not focused', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);
    expect(controller.hasSelection()).toBe(true);

    canvasView.canvas.selection = new Set();
    inputEl.blur();

    vi.advanceTimersByTime(250);

    expect(controller.hasSelection()).toBe(false);
    expect(contextTray.clearItems).toHaveBeenCalledWith('canvas-selection');
  });

  it('preserves selection when input is focused (sticky)', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);
    expect(controller.hasSelection()).toBe(true);

    canvasView.canvas.selection = new Set();
    inputEl.focus();

    vi.advanceTimersByTime(250);

    expect(controller.hasSelection()).toBe(true);
    expect(contextTray.clearItems).not.toHaveBeenCalledWith('canvas-selection');
  });

  it('returns null context when no selection', () => {
    canvasView.canvas.selection = new Set();
    startPolling(controller);
    vi.advanceTimersByTime(250);

    expect(controller.getContext()).toBeNull();
  });

  it('does not update when selection unchanged', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);

    vi.mocked(contextTray.setItems).mockClear();

    vi.advanceTimersByTime(250);

    expect(contextTray.setItems).not.toHaveBeenCalled();
  });

  it('prefers active canvas leaf when multiple canvases are open', () => {
    const inactiveCanvasView = new CanvasView('inactive.canvas', ['inactive-node']);
    const activeCanvasView = new CanvasView('active.canvas', ['active-node']);
    vi.mocked(app.workspace.getLeavesOfType).mockReturnValue([
      Object.assign(new WorkspaceLeaf(), { view: inactiveCanvasView }),
      Object.assign(new WorkspaceLeaf(), { view: activeCanvasView }),
    ]);
    vi.mocked(app.workspace.getMostRecentLeaf).mockReturnValue(Object.assign(new WorkspaceLeaf(), { view: activeCanvasView }));

    startPolling(controller);
    vi.advanceTimersByTime(250);

    expect(controller.getContext()).toEqual({
      canvasPath: 'active.canvas',
      nodeIds: ['active-node'],
    });
  });

  it('handles no canvas view gracefully', () => {
    vi.mocked(app.workspace.getMostRecentLeaf).mockReturnValue(null);
    vi.mocked(app.workspace.getLeavesOfType).mockReturnValue([]);

    startPolling(controller);
    vi.advanceTimersByTime(250);

    expect(controller.hasSelection()).toBe(false);
    expect(controller.getContext()).toBeNull();
  });

  it('clear() resets state and indicator', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);
    expect(controller.hasSelection()).toBe(true);

    controller.clear();

    expect(controller.hasSelection()).toBe(false);
    expect(contextTray.clearItems).toHaveBeenCalledWith('canvas-selection');
  });

  it('clears selection from the tray remove action', () => {
    startPolling(controller);
    vi.advanceTimersByTime(250);

    fireEvent.click(within(trayEl).getByRole('button', { name: 'Remove 2 nodes selected' }));

    expect(controller.hasSelection()).toBe(false);
    expect(contextTray.clearItems).toHaveBeenCalledWith('canvas-selection');
  });

  describe('Excluded tags', () => {
    const tagged = { tags: [{ tag: '#private', position: {} as never }] };

    /** A saved canvas with one node of each kind, and notes Obsidian has cached tags for. */
    function useCanvas(
      json: string | Error,
      excludedTags: string[] = ['private'],
      noteCaches: Record<string, import('obsidian').CachedMetadata | null> = {
        'notes/Secret.md': tagged,
        'notes/Open.md': { tags: [] },
      },
    ) {
      const canvasFile = vaultFile('my-canvas.canvas');
      const notes = Object.keys(noteCaches).map(path => vaultFile(path));
      vi.spyOn(app.vault, 'getAllLoadedFiles').mockReturnValue([canvasFile, ...notes]);
      vi.spyOn(app.vault, 'read').mockImplementation(async () => {
        if (json instanceof Error) throw json;
        return json;
      });
      vi.spyOn(app.metadataCache, 'getFileCache').mockImplementation(file => noteCaches[file.path] ?? null);
      controller = new CanvasSelectionController(app, contextTray, inputEl, undefined, () => excludedTags);
    }
    const canvasJson = JSON.stringify({
      nodes: [
        { id: 'secretFile', type: 'file', file: 'notes/Secret.md' },
        { id: 'openFile', type: 'file', file: 'notes/Open.md' },
        { id: 'secretText', type: 'text', text: 'Trip plan #private' },
        { id: 'openText', type: 'text', text: 'Trip plan #public' },
        { id: 'group', type: 'group', label: '#private' },
      ],
    });

    async function select(ids: string[]) {
      canvasView.canvas.selection = new Set(ids.map(id => ({ id })));
      startPolling(controller);
      await vi.advanceTimersByTimeAsync(250);
    }

    it('should drop a file node whose note has an Excluded tag', async () => {
      useCanvas(canvasJson);
      await select(['secretFile', 'openFile']);

      expect(controller.getContext()?.nodeIds).toEqual(['openFile']);
    });

    it('should drop a text node that contains an Excluded tag', async () => {
      useCanvas(canvasJson);
      await select(['secretText', 'openText']);

      expect(controller.getContext()?.nodeIds).toEqual(['openText']);
    });

    it('should keep a group node, which has no note or text', async () => {
      useCanvas(canvasJson);
      await select(['group']);

      expect(controller.getContext()?.nodeIds).toEqual(['group']);
    });

    it('should say in the chip how many nodes were left out', async () => {
      useCanvas(canvasJson);
      await select(['secretFile', 'secretText', 'openFile']);

      expect(contextTray.setItems).toHaveBeenLastCalledWith('canvas-selection', [
        expect.objectContaining({ label: '1 node selected · 2 excluded by tag' }),
      ]);
    });

    it('should send no context when every selected node is excluded', async () => {
      useCanvas(canvasJson);
      await select(['secretFile']);

      expect(controller.getContext()).toBeNull();
    });

    it('should still show the chip when every selected node is excluded', async () => {
      useCanvas(canvasJson);
      await select(['secretFile']);

      expect(contextTray.setItems).toHaveBeenLastCalledWith('canvas-selection', [
        expect.objectContaining({ label: '1 excluded by tag' }),
      ]);
    });

    it('should exclude a selected node that is not in the saved canvas', async () => {
      useCanvas(canvasJson);
      await select(['justAdded']);

      expect(controller.getContext()).toBeNull();
    });

    it('should exclude every selected node when the canvas cannot be read', async () => {
      useCanvas(new Error('read failed'));
      await select(['openFile', 'openText']);

      expect(controller.getContext()).toBeNull();
    });

    it('should exclude every selected node when the canvas is not valid JSON Canvas', async () => {
      useCanvas('not json');
      await select(['openFile']);

      expect(controller.getContext()).toBeNull();
    });

    it('should exclude a file node whose note metadata is not loaded', async () => {
      useCanvas(canvasJson, ['private'], { 'notes/Secret.md': null, 'notes/Open.md': null });
      await select(['openFile']);

      expect(controller.getContext()).toBeNull();
    });

    it('should not read the canvas file when no Excluded tag is configured', async () => {
      useCanvas(canvasJson, []);
      await select(['secretFile']);

      expect(app.vault.read).not.toHaveBeenCalled();
    });

    it('should keep every node when no Excluded tag is configured', async () => {
      useCanvas(canvasJson, []);
      await select(['secretFile', 'secretText']);

      expect(controller.getContext()?.nodeIds).toEqual(['secretFile', 'secretText']);
    });

    it('should not apply a result that arrives after the selection was cleared', async () => {
      useCanvas(canvasJson);
      canvasView.canvas.selection = new Set([{ id: 'openFile' }]);
      startPolling(controller);
      vi.advanceTimersByTime(250);
      controller.clear();
      await vi.advanceTimersByTimeAsync(0);

      expect(controller.getContext()).toBeNull();
    });
  });
});
