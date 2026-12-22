/** @vitest-environment jsdom */

import { fireEvent, waitFor, within } from '@testing-library/dom';

import type { KiroPermissionRulesResult } from '@/providers/kiro/app/KiroPermissionRules';
import { renderKiroPermissionRulesSection } from '@/providers/kiro/ui/KiroPermissionRulesSection';

const rule = (over: Record<string, unknown>) => ({
  capability: 'fs_write', effect: 'allow', exclude: [], match: ['/vault/a.md'], scope: 'user',
  source: '/home/u/.kiro/settings/permissions.yaml', ...over,
}) as never;

async function mountAndLoad(result: KiroPermissionRulesResult | Error): Promise<HTMLElement> {
  const container = document.body.createDiv();
  renderKiroPermissionRulesSection(container, {
    load: async () => { if (result instanceof Error) throw result; return result; },
  });
  fireEvent.click(within(container).getByRole('button', { name: 'Reload' }));
  const body = container.querySelector('.claudian-kiro-permission-rules') as HTMLElement;
  await waitFor(() => {
    expect(body.textContent).toBeTruthy();
    expect(body.textContent).not.toContain('Loading');
  });
  return body;
}

describe('renderKiroPermissionRulesSection', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('should tell the user to start a chat first when no session is known', async () => {
    const body = await mountAndLoad({ kind: 'noSession' });

    expect(body.textContent).toContain('Start a chat on the V3 engine once');
  });

  it('should show the rule effect, capability, target and the file to edit for a user rule', async () => {
    const body = await mountAndLoad({ kind: 'rules', rules: [rule({})] });

    expect(body.textContent).toMatch(/allow.*fs_write.*\/vault\/a\.md/);
    expect(body.textContent).toContain('/home/u/.kiro/settings/permissions.yaml');
  });

  it('should say a built-in rule cannot be removed and offer no delete button', async () => {
    const body = await mountAndLoad({
      kind: 'rules', rules: [rule({ effect: 'deny', scope: 'kiro', source: 'kiro-scope' })],
    });

    expect({ note: /cannot be removed/.test(body.textContent ?? ''), buttons: body.querySelectorAll('button').length })
      .toEqual({ note: true, buttons: 0 });
  });

  it('should show an unknown scope as the raw string', async () => {
    const body = await mountAndLoad({ kind: 'rules', rules: [rule({ scope: 'future-scope', source: 'x' })] });

    expect(body.textContent).toContain('future-scope');
  });

  it('should say an organization rule is managed elsewhere', async () => {
    const body = await mountAndLoad({
      kind: 'rules', rules: [rule({ effect: 'deny', scope: 'administration', source: 'managed-settings.json' })],
    });

    expect(body.textContent).toContain('organization');
  });

  it('should say there are no rules for an empty list', async () => {
    const body = await mountAndLoad({ kind: 'rules', rules: [] });

    expect(body.textContent).toContain('no permission rules');
  });

  it('should explain an unexpected reply', async () => {
    const body = await mountAndLoad({ kind: 'unexpected' });

    expect(body.textContent).toContain('shape Kirodian does not know');
  });

  it('should show the failure message with the unpublished-method hint', async () => {
    const body = await mountAndLoad({ kind: 'failed', message: 'Method not found' });

    expect(body.textContent).toMatch(/Method not found.*not publish/s);
  });

  it('should show a failure when load itself throws', async () => {
    const body = await mountAndLoad(new Error('boom'));

    expect(body.textContent).toContain('boom');
  });
});
