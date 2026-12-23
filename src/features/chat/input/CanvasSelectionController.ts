import type { App, ItemView } from 'obsidian';
import { TFile } from 'obsidian';

import type { CanvasSelectionContext } from '@/core/prompt/canvasContext';
import type { ComposerContextTray } from '@/features/chat/composer/ComposerContextTray';
import { t } from '@/i18n/i18n';
import {
  isPathExcludedFromContext,
  textHasExcludedTag,
} from '@/shared/excluded-tags/excludedTags';

type CanvasSelectionNode = { id?: unknown };

type CanvasViewLike = ItemView & {
  canvas?: {
    selection?: Set<CanvasSelectionNode>;
  };
  file?: {
    path?: unknown;
  };
};

interface RawCanvasSelection {
  readonly canvasPath: string;
  readonly nodeIds: readonly string[];
}

export class CanvasSelectionController {
  private app: App;
  private contextTray: ComposerContextTray;
  private inputEl: HTMLElement;
  private onUserSelectionChanged: (() => void) | null;
  private storedSelection: CanvasSelectionContext | null = null;
  private sourceView: CanvasViewLike | null = null;
  /** What is selected on the canvas, before Excluded tags drop nodes from `storedSelection`. */
  private rawSelection: RawCanvasSelection | null = null;
  private excludedCount = 0;
  private resolveVersion = 0;
  private getExcludedTags: () => readonly string[];

  constructor(
    app: App,
    contextTray: ComposerContextTray,
    inputEl: HTMLElement,
    onUserSelectionChanged?: () => void,
    getExcludedTags?: () => readonly string[],
  ) {
    this.getExcludedTags = getExcludedTags ?? (() => []);
    this.app = app;
    this.contextTray = contextTray;
    this.inputEl = inputEl;
    this.onUserSelectionChanged = onUserSelectionChanged ?? null;
  }

  /** One polling tick; ComposerSelections owns the cadence. */
  poll(): void {
    const canvasView = this.#getCanvasView();
    if (!canvasView) {
      const activeView = this.app.workspace.getMostRecentLeaf?.()?.view;
      const ownInputHandoff = this.inputEl.contains(this.#getActiveElement())
        && activeView?.containerEl?.contains(this.inputEl)
        && this.sourceView?.file?.path === this.rawSelection?.canvasPath
        && this.app.workspace.getLeavesOfType('canvas').some(leaf => leaf.view === this.sourceView);
      if (!ownInputHandoff) this.#clearSelection();
      return;
    }

    const canvas = canvasView.canvas;
    if (!canvas?.selection) return;

    const selection = canvas.selection;
    const canvasPath = canvasView.file?.path;
    if (typeof canvasPath !== 'string' || !canvasPath) return;

    const nodeIds = [...selection]
      .map(node => node.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (nodeIds.length > 0) {
      const sameSelection = this.sourceView === canvasView && this.rawSelection
        && this.rawSelection.canvasPath === canvasPath
        && this.rawSelection.nodeIds.length === nodeIds.length
        && this.rawSelection.nodeIds.every(id => nodeIds.includes(id));

      if (!sameSelection) {
        this.sourceView = canvasView;
        this.rawSelection = { canvasPath, nodeIds };
        const excludedTags = this.getExcludedTags();
        if (excludedTags.length === 0) {
          this.#apply(canvasPath, nodeIds, 0);
        } else {
          // Nothing is sent until the nodes are judged.
          this.storedSelection = null;
          void this.#resolveExclusions(canvasPath, nodeIds, excludedTags);
        }
      }
    } else if (!this.inputEl.contains(this.#getActiveElement())
      || this.sourceView !== canvasView || this.rawSelection?.canvasPath !== canvasPath) {
      this.#clearSelection();
    }
  }

  #apply(canvasPath: string, keptIds: readonly string[], excludedCount: number): void {
    this.storedSelection = keptIds.length > 0 ? { canvasPath, nodeIds: [...keptIds] } : null;
    this.excludedCount = excludedCount;
    this.updateIndicator();
    this.onUserSelectionChanged?.();
  }

  /**
   * Splits the selected nodes by reading the saved `.canvas` JSON (JSON Canvas 1.0) through the Vault,
   * not Obsidian's internal `canvas.nodes`. A `file` node is excluded when its note has an Excluded tag,
   * a `text` node when its text contains one. Anything unreadable or not found in the saved file
   * (such as a node added a moment ago) is excluded.
   * shortcut: an unsaved edit to a node is not seen until Obsidian saves the canvas.
   */
  async #resolveExclusions(
    canvasPath: string,
    nodeIds: readonly string[],
    excludedTags: readonly string[],
  ): Promise<void> {
    const version = ++this.resolveVersion;
    const excluded = await this.#findExcludedNodeIds(canvasPath, nodeIds, excludedTags);
    if (version !== this.resolveVersion) return;
    this.#apply(canvasPath, nodeIds.filter(id => !excluded.has(id)), excluded.size);
  }

  async #findExcludedNodeIds(
    canvasPath: string,
    nodeIds: readonly string[],
    excludedTags: readonly string[],
  ): Promise<Set<string>> {
    const all = new Set(nodeIds);
    const canvasFile = this.app.vault.getAbstractFileByPath(canvasPath);
    if (!(canvasFile instanceof TFile)) return all;
    let nodes: unknown;
    try {
      nodes = (JSON.parse(await this.app.vault.read(canvasFile)) as { nodes?: unknown }).nodes;
    } catch {
      return all;
    }
    if (!Array.isArray(nodes)) return all;
    const byId = new Map<string, Record<string, unknown>>();
    for (const node of nodes as unknown[]) {
      if (typeof node === 'object' && node !== null && typeof (node as { id?: unknown }).id === 'string') {
        byId.set((node as { id: string }).id, node as Record<string, unknown>);
      }
    }
    const excluded = new Set<string>();
    for (const id of nodeIds) {
      const node = byId.get(id);
      if (
        !node
        || (node.type === 'file' && typeof node.file === 'string'
          && isPathExcludedFromContext(this.app, node.file, excludedTags))
        || (node.type === 'text' && typeof node.text === 'string'
          && textHasExcludedTag(node.text, excludedTags))
      ) {
        excluded.add(id);
      }
    }
    return excluded;
  }

  #getActiveElement(): Element | null {
    return this.inputEl.ownerDocument?.activeElement ?? null;
  }

  #getCanvasView(): CanvasViewLike | null {
    const activeLeaf = this.app.workspace.getMostRecentLeaf?.();
    const activeView = activeLeaf?.view as CanvasViewLike | undefined;
    if (activeView?.getViewType?.() === 'canvas' && activeView.file) {
      return activeView;
    }

    return null;
  }

  private updateIndicator(): void {
    if (this.storedSelection || this.excludedCount > 0) {
      const nodeIds = this.storedSelection?.nodeIds ?? [];
      const labelParts: string[] = [];
      if (nodeIds.length > 0) {
        labelParts.push(`${nodeIds.length === 1 ? '1 node' : `${nodeIds.length} nodes`} selected`);
      }
      if (this.excludedCount > 0) {
        labelParts.push(t('chat.excludedTags.canvasExcluded', { count: String(this.excludedCount) }));
      }
      const label = labelParts.join(' · ');
      this.contextTray.setItems('canvas-selection', [{
        id: 'canvas-selection',
        kind: 'selection',
        label,
        icon: 'network',
        ariaLabel: label,
        ...(this.storedSelection && nodeIds.length > 0
          ? { inspect: { path: this.storedSelection.canvasPath, size: { unit: 'nodes' as const, value: nodeIds.length } } }
          : {}),
        onRemove: () => {
          this.clear();
          this.onUserSelectionChanged?.();
        },
      }]);
    } else {
      this.contextTray.clearItems('canvas-selection');
    }
  }

  getContext(): CanvasSelectionContext | null {
    return this.storedSelection;
  }

  hasSelection(): boolean {
    return this.storedSelection !== null;
  }

  #clearSelection(): void {
    if (!this.rawSelection) return;
    this.clear();
    this.onUserSelectionChanged?.();
  }

  clear(): void {
    this.resolveVersion++;
    this.sourceView = null;
    this.rawSelection = null;
    this.storedSelection = null;
    this.excludedCount = 0;
    this.updateIndicator();
  }
}
