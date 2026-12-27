import type { App } from 'obsidian';

import { t } from '@/i18n/i18n';
import { AccessibleModal } from '@/shared/modals/AccessibleModal';

import { compactSelectedText, type ReviewStore } from './reviewComments';

/** Asks for the comment text. Resolves with the text, or null when cancelled or empty. */
export class ReviewCommentModal extends AccessibleModal {
  private result: string | null = null;
  private resolve: ((value: string | null) => void) | null = null;

  constructor(app: App, private readonly quote: string, private readonly initial = '') {
    super(app);
    this.setTitle(t('markdownReview.commentTitle'));
  }

  openAndWait(): Promise<string | null> {
    return new Promise(resolve => {
      this.resolve = resolve;
      this.open();
    });
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl('blockquote', { text: compactSelectedText(this.quote) });
    const input = contentEl.createEl('textarea', { attr: { 'aria-label': t('markdownReview.commentLabel'), rows: '4' } });
    input.value = this.initial;
    const save = contentEl.createEl('button', { text: t('common.save'), attr: { type: 'button' } });
    save.addEventListener('click', () => {
      this.result = input.value.trim() || null;
      this.close();
    });
    contentEl.createEl('button', { text: t('common.cancel'), attr: { type: 'button' } })
      .addEventListener('click', () => this.close());
    input.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    this.resolve?.(this.result);
    this.resolve = null;
  }
}

export interface ReviewListModalDeps {
  store: ReviewStore;
  /** Adds the queued comments to the chat input. Returns false when no chat input is available. */
  send: () => boolean;
}

/** Lists queued comments; each can be edited or deleted before they are sent. */
export class ReviewListModal extends AccessibleModal {
  private unsubscribe: (() => void) | null = null;

  constructor(app: App, private readonly deps: ReviewListModalDeps) {
    super(app);
  }

  onOpen(): void {
    this.unsubscribe = this.deps.store.onChange(() => this.#render());
    this.#render();
  }

  onClose(): void {
    this.unsubscribe?.();
    this.contentEl.empty();
  }

  #render(): void {
    const { contentEl } = this;
    const comments = this.deps.store.list();
    this.setTitle(t('markdownReview.listTitle', { count: String(comments.length) }));
    contentEl.empty();
    if (comments.length === 0) {
      contentEl.createEl('p', { text: t('markdownReview.empty') });
      return;
    }
    const list = contentEl.createEl('ul');
    for (const c of comments) {
      const item = list.createEl('li');
      const range = c.lineStart === c.lineEnd ? `L${c.lineStart}` : `L${c.lineStart}-${c.lineEnd}`;
      item.createDiv({ text: `${c.notePath} ${range}` });
      item.createEl('blockquote', { text: compactSelectedText(c.selectedText) });
      item.createDiv({ text: c.comment });
      item.createEl('button', { text: t('common.edit'), attr: { type: 'button' } })
        .addEventListener('click', () => {
          void new ReviewCommentModal(this.app, c.selectedText, c.comment).openAndWait().then(text => {
            if (text) this.deps.store.update(c.id, text);
          });
        });
      item.createEl('button', { text: t('common.delete'), attr: { type: 'button' } })
        .addEventListener('click', () => this.deps.store.remove(c.id));
    }
    contentEl.createEl('button', { text: t('markdownReview.send'), attr: { type: 'button' } })
      .addEventListener('click', () => {
        if (this.deps.send()) this.close();
      });
  }
}
