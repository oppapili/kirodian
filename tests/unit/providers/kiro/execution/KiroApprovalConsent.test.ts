// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/approval-v3-consent.jsonl"]}
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPRequestPermissionRequest } from '@/providers/acp';
import { applyKiroConsent, expandKiroPersistentOptions } from '@/providers/kiro/execution/KiroApprovalConsent';

const FRAMES = fs
  .readFileSync(path.join(__dirname, '../../../../fixtures/providers/kiro/acp/approval-v3-consent.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map(line => JSON.parse(line) as { params: ACPRequestPermissionRequest });
const WRITE_FILE = FRAMES[1].params;

function expand(request: ACPRequestPermissionRequest = WRITE_FILE) {
  return expandKiroPersistentOptions(request);
}

describe('expandKiroPersistentOptions', () => {
  it('should name the exact resource the agent supplied in every persistent label', () => {
    const labels = expand().request.options
      .filter(option => option.kind === 'allow_always' || option.kind === 'reject_always')
      .map(option => option.name.includes('a.txt'));

    expect(labels).toEqual([true, true, true, true, true, true]);
  });

  it('should keep one-time options unchanged', () => {
    const ids = expand().request.options
      .filter(option => option.kind === 'allow_once' || option.kind === 'reject_once')
      .map(option => option.optionId);

    expect(ids).toEqual(['accept', 'reject']);
  });

  it('should offer only the scopes the agent lists', () => {
    const kiro = WRITE_FILE._meta!.kiro as { consent: Record<string, unknown> };
    const request = { ...WRITE_FILE, _meta: { kiro: { ...kiro, consent: { ...kiro.consent, scopes: ['user', 'bogus'] } } } };

    expect(expand(request).request.options.map(option => option.optionId))
      .toEqual(['accept', 'always-accept:user', 'reject', 'always-reject:user']);
  });

  it('should drop persistent options when the agent says the consent is not persistable', () => {
    const kiro = WRITE_FILE._meta!.kiro as { consent: Record<string, unknown> };
    const request = { ...WRITE_FILE, _meta: { kiro: { ...kiro, consent: { ...kiro.consent, persistableConsent: false } } } };

    expect(expand(request).request.options.map(option => option.optionId)).toEqual(['accept', 'reject']);
  });
});

describe('applyKiroConsent', () => {
  it('should return the original option id with canonical consent for a persistent variant', () => {
    const { consent } = expand();

    expect(applyKiroConsent({ outcome: { optionId: 'always-accept:workspace', outcome: 'selected' } }, consent)).toEqual({
      _meta: { kiro: { consent: { resource: 'a.txt', scope: 'workspace', workspaceRoot: '/workspace/project' } } },
      outcome: { optionId: 'always-accept', outcome: 'selected' },
    });
  });

  it('should leave a one-time selection without consent metadata', () => {
    const response = { outcome: { optionId: 'accept', outcome: 'selected' as const } };

    expect(applyKiroConsent(response, expand().consent)).toBe(response);
  });

  it('should leave a cancelled response unchanged', () => {
    const response = { outcome: { outcome: 'cancelled' as const } };

    expect(applyKiroConsent(response, expand().consent)).toBe(response);
  });
});
