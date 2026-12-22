/** What kind of per-send context an inspector entry stands for. */
export type ContextInspectorKind =
  | 'note'
  | 'backlinks'
  | 'mention'
  | 'editor-selection'
  | 'browser-selection'
  | 'canvas-selection'
  | 'image';

/** Approximate size of one entry, in the unit that fits its kind. */
export interface ContextSize {
  unit: 'chars' | 'bytes' | 'nodes' | 'links';
  value: number;
}

/** One line of the inspector: a summary of context that the next send carries, never its text. */
export interface ContextInspectorEntry {
  id: string;
  kind: ContextInspectorKind;
  path?: string;
  size?: ContextSize;
  /** Present only when the user can drop this item from the next send. */
  onRemove?: () => void;
}

/** A place that knows some of the context the next send carries. */
export interface ContextInspectorSource {
  id: string;
  collect(): readonly ContextInspectorEntry[];
}

/**
 * Registry behind the composer's context list. A new kind of context shows up by registering a source;
 * a source lists only what the next send really carries (context left out by Excluded tags is not listed).
 */
export class ContextInspector {
  private readonly sources = new Map<string, ContextInspectorSource>();
  private readonly listeners = new Set<() => void>();

  register(source: ContextInspectorSource): () => void {
    this.sources.set(source.id, source);
    this.notifyChanged();
    return () => {
      if (this.sources.get(source.id) === source) {
        this.sources.delete(source.id);
        this.notifyChanged();
      }
    };
  }

  entries(): ContextInspectorEntry[] {
    return [...this.sources.values()].flatMap(source => source.collect());
  }

  /** Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  notifyChanged(): void {
    for (const listener of [...this.listeners]) listener();
  }

  destroy(): void {
    this.sources.clear();
    this.listeners.clear();
  }
}
