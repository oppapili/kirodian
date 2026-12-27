import type { Command } from 'obsidian';
import { MarkdownView, Notice } from 'obsidian';

import type { FeatureHost } from '@/features/FeatureHost';
import { t } from '@/i18n/i18n';
import { excludedFromContextMessage, isPathExcludedFromContext } from '@/shared/excluded-tags/excludedTags';

import { prepareReviewSend, ReviewStore } from './reviewComments';
import { ReviewCommentModal, ReviewListModal } from './ReviewModals';
import { ReviewSectionIndex } from './ReviewSectionIndex';

export interface MarkdownReviewDeps {
  readonly host: FeatureHost;
  /** Appends text to the chat input without sending it; false when no chat input is available. */
  readonly appendToChatInput: (text: string) => boolean;
}

export interface MarkdownReview {
  readonly postProcessor: ReviewSectionIndex['postProcessor'];
  readonly commands: Command[];
}

/** Collects comments on reading-mode selections and adds them to the chat input as one message. */
export function createMarkdownReview(deps: MarkdownReviewDeps): MarkdownReview {
  const { host } = deps;
  const store = new ReviewStore();
  const index = new ReviewSectionIndex();
  const isExcluded = (path: string) => isPathExcludedFromContext(host.app, path, host.settings.excludedTags);

  const currentSelection = (): { view: MarkdownView; range: Range; text: string } | null => {
    const view = host.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view || view.getMode() !== 'preview') return null;
    const selection = view.containerEl.ownerDocument.getSelection();
    const text = selection?.toString() ?? '';
    if (!selection || selection.rangeCount === 0 || !text.trim()) return null;
    const range = selection.getRangeAt(0);
    if (!view.containerEl.contains(range.commonAncestorContainer)) return null;
    return { view, range, text };
  };

  const send = (): boolean => {
    const plan = prepareReviewSend(store.list(), isExcluded);
    if (plan.excludedPaths.length) new Notice(excludedFromContextMessage(plan.excludedPaths));
    if (!plan.message) {
      store.clear();
      return false;
    }
    if (!deps.appendToChatInput(plan.message)) {
      new Notice(t('markdownReview.noChatInput'));
      return false;
    }
    store.clear();
    return true;
  };

  return {
    postProcessor: index.postProcessor,
    commands: [
      {
        id: 'markdown-review-add',
        name: 'Add review comment',
        checkCallback: (checking: boolean) => {
          if (!currentSelection()) return false;
          if (!checking) void addComment();
          return true;
        },
      },
      {
        id: 'markdown-review-open',
        name: 'Open review comments',
        callback: () => new ReviewListModal(host.app, { store, send }).open(),
      },
    ],
  };

  async function addComment(): Promise<void> {
    const selected = currentSelection();
    if (!selected) return;
    const location = index.locate(selected.range);
    if (!location) {
      new Notice(t('markdownReview.noLocation'));
      return;
    }
    if (isExcluded(location.notePath)) {
      new Notice(excludedFromContextMessage([location.notePath]));
      return;
    }
    const comment = await new ReviewCommentModal(host.app, selected.text).openAndWait();
    if (comment) store.add({ ...location, selectedText: selected.text, comment });
  }
}
