/** @vitest-environment jsdom */

import { axe } from '@test/helpers/accessibility';
import { vaultFile } from '@test/helpers/vaultEntries';
import { fireEvent, within } from '@testing-library/dom';
import { App } from 'obsidian';

import { ComposerContextTray } from '@/features/chat/composer/ComposerContextTray';
import { ContextInspector } from '@/features/chat/composer/ContextInspector';
import {
  createLinkedContentInspectorSource,
  createMentionInspectorSource,
} from '@/features/chat/composer/ContextInspectorSources';
import { ContextInspectorView } from '@/features/chat/composer/ContextInspectorView';

afterEach(() => {
  document.body.replaceChildren();
});

function mountView(inspector: ContextInspector) {
  const hostEl = document.body.createDiv();
  const view = new ContextInspectorView(hostEl, inspector);
  const open = () => fireEvent.click(within(hostEl).getByRole('button', { name: /^Context/ }));
  return { hostEl, view, open, ui: within(hostEl) };
}

function createVault(notes: Record<string, { size: number; tags?: string[] }>) {
  const files = Object.entries(notes).map(([path, { size }]) =>
    Object.assign(vaultFile(path), { stat: { size, ctime: 0, mtime: 0 } }));
  const app = new App();
  vi.spyOn(app.vault, 'getFiles').mockReturnValue(files);
  vi.spyOn(app.vault, 'getAbstractFileByPath').mockImplementation(
    path => files.find(file => file.path === path) ?? null,
  );
  vi.spyOn(app.metadataCache, 'getFileCache').mockImplementation(file => ({
    tags: (notes[file.path]?.tags ?? []).map(tag => ({ tag, position: {} as never })),
  }));
  return app;
}

describe('ContextInspector', () => {
  it('should list an entry from a registered source with its kind, path and size', () => {
    const inspector = new ContextInspector();
    inspector.register({
      id: 'x',
      collect: () => [{ id: 'n', kind: 'note', path: 'Notes/Plan.md', size: { unit: 'bytes', value: 2048 } }],
    });
    const { open, ui } = mountView(inspector);

    open();

    expect(ui.getByRole('listitem').textContent).toBe('NoteNotes/Plan.md2.0 KB');
  });

  it('should show a source registered after the view was mounted, and drop it when unregistered', () => {
    const inspector = new ContextInspector();
    const { open, ui } = mountView(inspector);
    open();
    expect(ui.getByText('Nothing extra is attached to the next message.')).toBeDefined();

    const unregister = inspector.register({
      id: 'late',
      collect: () => [{ id: 'l', kind: 'backlinks', path: 'A.md', size: { unit: 'links', value: 3 } }],
    });
    expect(ui.getByRole('button', { name: 'Context (1)' })).toBeDefined();
    expect(ui.getByText('3 links')).toBeDefined();

    unregister();
    expect(ui.getByRole('button', { name: 'Context (0)' })).toBeDefined();
  });

  it('should run an entry\'s remove action from its remove button', () => {
    const onRemove = vi.fn();
    const inspector = new ContextInspector();
    inspector.register({ id: 'x', collect: () => [{ id: 'n', kind: 'note', path: 'A.md', onRemove }] });
    const { open, ui } = mountView(inspector);
    open();

    fireEvent.click(ui.getByRole('button', { name: 'Remove Note A.md' }));

    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('should have an accessible toggle that Escape closes', async () => {
    const inspector = new ContextInspector();
    inspector.register({ id: 'x', collect: () => [{ id: 'n', kind: 'note', path: 'A.md' }] });
    const { hostEl, open, ui } = mountView(inspector);
    open();
    const toggle = ui.getByRole('button', { name: 'Context (1)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(await axe(hostEl)).toHaveNoViolations();

    fireEvent.keyDown(toggle, { key: 'Escape' });

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('should list tray selections and images, and removing one clears the chip', () => {
    const inspector = new ContextInspector();
    const tray = new ComposerContextTray(document.body.createDiv(), { onDidChange: () => inspector.notifyChanged() });
    inspector.register({ id: 'tray', collect: () => tray.inspectorEntries() });
    const onRemove = vi.fn(() => tray.clearItems('editor-selection'));
    tray.setItems('editor-selection', [{
      id: 'editor-selection',
      kind: 'selection',
      label: '2 lines selected',
      inspect: { path: 'Notes/Plan.md', size: { unit: 'chars', value: 42 } },
      onRemove,
    }]);
    tray.setItems('images', [{ id: 'i', kind: 'image', label: 'Image', inspect: { path: 'a.png', size: { unit: 'bytes', value: 512 } } }]);
    const { open, ui } = mountView(inspector);
    open();
    expect(ui.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Editor selectionNotes/Plan.md42 chars×',
      'Imagea.png512 B',
    ]);

    fireEvent.click(ui.getByRole('button', { name: 'Remove Editor selection Notes/Plan.md' }));

    expect(ui.getAllByRole('listitem')).toHaveLength(1);
  });

  it('should not list a tray chip that carries no inspector data, such as a Canvas selection of only excluded nodes', () => {
    const tray = new ComposerContextTray(document.body.createDiv());
    tray.setItems('canvas-selection', [{ id: 'canvas-selection', kind: 'selection', label: '1 excluded' }]);

    expect(tray.inspectorEntries()).toEqual([]);
  });
});

describe('Context inspector sources', () => {
  const notes = {
    'Notes/Plan.md': { size: 1500 },
    'Notes/Secret.md': { size: 10, tags: ['#private'] },
    'Notes/Open.md': { size: 20 },
  };

  function linked(mode: 'auto-draft' | 'locked', app = createVault(notes)) {
    Object.assign(app.metadataCache, {
      resolvedLinks: { 'Notes/Open.md': { 'Notes/Plan.md': 1 }, 'Notes/Secret.md': { 'Notes/Plan.md': 1 } },
    });
    const selectExplicit = vi.fn();
    return {
      selectExplicit,
      source: createLinkedContentInspectorSource({
        app,
        controller: { getSnapshot: () => ({ mode, path: 'Notes/Plan.md' }), selectExplicit },
        getBacklinkSettings: () => ({ enabled: true, limit: 20 }),
        getExcludedTags: () => ['private'],
      }),
    };
  }

  it('should list the Linked content Note and its Backlinks without the notes an Excluded tag leaves out', () => {
    const entries = linked('auto-draft').source.collect();

    expect(entries.map(({ kind, path, size }) => ({ kind, path, size }))).toEqual([
      { kind: 'note', path: 'Notes/Plan.md', size: { unit: 'bytes', value: 1500 } },
      { kind: 'backlinks', path: 'Notes/Plan.md', size: { unit: 'links', value: 1 } },
    ]);
  });

  it('should drop the Linked content Note through the controller', () => {
    const { source, selectExplicit } = linked('auto-draft');

    source.collect()[0].onRemove?.();

    expect(selectExplicit).toHaveBeenCalledWith(null);
  });

  it('should list nothing once Linked content is locked, because later turns do not resend it', () => {
    expect(linked('locked').source.collect()).toEqual([]);
  });

  it('should list @ references but not a note an Excluded tag leaves out', () => {
    const source = createMentionInspectorSource({
      app: createVault(notes),
      getText: () => 'see @Notes/Open.md and @Notes/Secret.md',
      getExcludedTags: () => ['private'],
    });

    expect(source.collect().map(({ kind, path }) => ({ kind, path }))).toEqual([
      { kind: 'mention', path: 'Notes/Open.md' },
    ]);
  });
});
