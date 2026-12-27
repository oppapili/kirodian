/** @vitest-environment jsdom */

import { within } from '@testing-library/dom';

import {
  KiroLoadedContextStore,
  parseKiroMcpStatus,
  parseKiroSkillItems,
  parseKiroSteeringDocuments,
} from '@/providers/kiro/runtime/KiroLoadedContext';
import { renderKiroLoadedContextSection } from '@/providers/kiro/ui/KiroLoadedContextSection';

function mount(store: KiroLoadedContextStore): HTMLElement {
  const container = document.body.createDiv();
  renderKiroLoadedContextSection(container, store);
  return container;
}

describe('renderKiroLoadedContextSection', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('should tell the user nothing has been reported before a V3 session starts', () => {
    const container = mount(new KiroLoadedContextStore());

    expect(within(container).getByText(/No session has reported yet/)).toBeTruthy();
  });

  it('should warn with the server name and error text when an MCP server failed', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroMcpStatus({
      servers: [{ errorMessage: 'spawn missing ENOENT', name: 'broken', status: 'failed' }],
      sessionId: 's1',
    })!);
    const container = mount(store);

    expect(within(container).getByRole('alert').textContent).toContain('broken');
  });

  it('should list steering and skills by name', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroSteeringDocuments({ documents: [{ name: 'code', scope: 'global' }], sessionId: 's1' })!);
    store.apply(parseKiroSkillItems({ items: [{ name: 'deploy', type: 'skill' }], sessionId: 's1' })!);
    const container = mount(store);

    expect(within(container).getByText('code (global)')).toBeTruthy();
    expect(within(container).getByText('deploy')).toBeTruthy();
  });

  it('should update the connection state without duplicating the server when a later snapshot arrives', () => {
    const store = new KiroLoadedContextStore();
    store.apply(parseKiroMcpStatus({ servers: [{ name: 'demo', status: 'connecting' }], sessionId: 's1' })!);
    const container = mount(store);
    store.apply(parseKiroMcpStatus({ servers: [{ name: 'demo', status: 'connected' }], sessionId: 's1' })!);

    expect(within(container).getAllByText(/^demo:/).map(element => element.textContent)).toEqual(['demo: connected']);
  });

  it.each([['Uninitialized'], ['uninitialized'], ['UNINITIALIZED']])(
    'should show a localized label instead of raw "%s" for the uninitialized status', (rawStatus) => {
      const store = new KiroLoadedContextStore();
      store.apply(parseKiroMcpStatus({ servers: [{ name: 'demo', status: rawStatus }], sessionId: 's1' })!);
      const container = mount(store);

      expect(within(container).getAllByText(/^demo:/).map(el => el.textContent)).toEqual(['demo: Not yet started']);
    },
  );

  it('should stop updating once its container is removed from the page', () => {
    const store = new KiroLoadedContextStore();
    const container = mount(store);
    container.remove();
    store.apply(parseKiroMcpStatus({ servers: [{ name: 'late', status: 'connected' }], sessionId: 's1' })!);

    expect(within(container).queryByText(/^late:/)).toBeNull();
  });
});
