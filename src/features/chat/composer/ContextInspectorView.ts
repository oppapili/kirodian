import type {
  ContextInspector,
  ContextInspectorEntry,
  ContextInspectorKind,
  ContextSize,
} from '@/features/chat/composer/ContextInspector';
import { t } from '@/i18n/i18n';

const KIND_LABEL_KEY = {
  note: 'chat.contextInspector.kind.note',
  backlinks: 'chat.contextInspector.kind.backlinks',
  mention: 'chat.contextInspector.kind.mention',
  'editor-selection': 'chat.contextInspector.kind.editorSelection',
  'browser-selection': 'chat.contextInspector.kind.browserSelection',
  'canvas-selection': 'chat.contextInspector.kind.canvasSelection',
  image: 'chat.contextInspector.kind.image',
} as const satisfies Record<ContextInspectorKind, string>;

/** Rounded size text: bytes become B / KB / MB, other units use their translated phrase. */
export function formatContextSize(size: ContextSize): string {
  if (size.unit === 'bytes') {
    if (size.value < 1024) return `${size.value} B`;
    if (size.value < 1024 * 1024) return `${(size.value / 1024).toFixed(1)} KB`;
    return `${(size.value / (1024 * 1024)).toFixed(1)} MB`;
  }
  return t(`chat.contextInspector.size.${size.unit}`, { count: size.value });
}

/**
 * Button and list that show what the next send carries. It renders summaries only (kind, path, size),
 * never the text that is sent.
 */
export class ContextInspectorView {
  private readonly buttonEl: HTMLButtonElement;
  private readonly panelEl: HTMLElement;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly hostEl: HTMLElement,
    private readonly inspector: ContextInspector,
  ) {
    this.hostEl.addClass('claudian-context-inspector');
    const panelId = `claudian-context-inspector-${Math.random().toString(36).slice(2, 10)}`;
    this.buttonEl = this.hostEl.createEl('button', {
      cls: 'claudian-context-inspector-toggle',
      attr: { type: 'button', 'aria-expanded': 'false', 'aria-controls': panelId },
    });
    this.panelEl = this.hostEl.createDiv({
      cls: 'claudian-context-inspector-panel claudian-hidden',
      attr: { id: panelId, role: 'region', 'aria-label': t('chat.contextInspector.title') },
    });
    this.buttonEl.addEventListener('click', () => this.#setOpen(this.panelEl.hasClass('claudian-hidden')));
    this.hostEl.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this.panelEl.hasClass('claudian-hidden')) {
        event.stopPropagation();
        this.#setOpen(false);
        this.buttonEl.focus();
      }
    });
    this.unsubscribe = inspector.subscribe(() => this.render());
    this.render();
  }

  render(): void {
    const entries = this.inspector.entries();
    this.buttonEl.setText(t('chat.contextInspector.button', { count: entries.length }));
    if (this.panelEl.hasClass('claudian-hidden')) return;
    this.#renderPanel(entries);
  }

  destroy(): void {
    this.unsubscribe();
    this.hostEl.empty();
  }

  #setOpen(open: boolean): void {
    this.panelEl.toggleClass('claudian-hidden', !open);
    this.buttonEl.setAttribute('aria-expanded', String(open));
    if (open) this.#renderPanel(this.inspector.entries());
  }

  #renderPanel(entries: readonly ContextInspectorEntry[]): void {
    this.panelEl.empty();
    if (entries.length === 0) {
      this.panelEl.createDiv({ cls: 'claudian-context-inspector-empty', text: t('chat.contextInspector.empty') });
      return;
    }
    const listEl = this.panelEl.createEl('ul', { cls: 'claudian-context-inspector-list' });
    for (const entry of entries) {
      const itemEl = listEl.createEl('li', { cls: 'claudian-context-inspector-item' });
      const kind = t(KIND_LABEL_KEY[entry.kind]);
      itemEl.createSpan({ cls: 'claudian-context-inspector-kind', text: kind });
      if (entry.path) itemEl.createSpan({ cls: 'claudian-context-inspector-path', text: entry.path });
      if (entry.size) itemEl.createSpan({ cls: 'claudian-context-inspector-size', text: formatContextSize(entry.size) });
      if (entry.onRemove) {
        const removeEl = itemEl.createEl('button', {
          cls: 'claudian-context-inspector-remove',
          text: '\u00D7',
          attr: { type: 'button', 'aria-label': t('chat.removeItem', { item: entry.path ? `${kind} ${entry.path}` : kind }) },
        });
        removeEl.addEventListener('click', entry.onRemove);
      }
    }
  }
}
