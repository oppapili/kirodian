// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/approval-*.jsonl"]}
import * as fs from 'node:fs';
import * as path from 'node:path';

import type {
  ACPRequestPermissionRequest,
  ACPSessionConfigOption,
} from '@/providers/acp';
import {
  ensureKiroSupervisedApproval,
  resolveKiroPermission,
} from '@/providers/kiro/execution/KiroApproval';

interface Frame {
  id?: number | string;
  method?: string;
  params?: ACPRequestPermissionRequest;
  result?: { configOptions?: ACPSessionConfigOption[] };
}

function loadFrames(name: string): Frame[] {
  const file = path.join(__dirname, '../../../../fixtures/providers/kiro/acp', name);
  return fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Frame);
}

const V3 = loadFrames('approval-v3.jsonl');
const V3_CONSENT = loadFrames('approval-v3-consent.jsonl');
const V2 = loadFrames('approval-v2.jsonl');
const V3_NEW_SESSION_OPTIONS = V3[0].result!.configOptions!;
const V3_SET_RESPONSE = V3[1].result!;
const V3_WRITE_FILE = V3[2].params!;
const V3_TURN_APPROVAL = V3[3].params!;
/** kiro-cli 3.10.2: the request lists the scopes it accepts. */
const V3_WRITE_FILE_SCOPES = V3_CONSENT[1].params!;
const V2_REQUEST = V2[1].params!;

const selected = (optionId: string) => ({ kind: 'respond', response: { outcome: { optionId, outcome: 'selected' } } });
const cancelled = { kind: 'respond', response: { outcome: { outcome: 'cancelled' } } };

describe('ensureKiroSupervisedApproval', () => {
  it('should send autopilot=off when the session advertises autopilot=on', async () => {
    const setConfigOption = vi.fn().mockResolvedValue(V3_SET_RESPONSE);

    await ensureKiroSupervisedApproval({ setConfigOption }, 'sess-1', V3_NEW_SESSION_OPTIONS);

    expect(setConfigOption).toHaveBeenCalledWith({ configId: 'autopilot', sessionId: 'sess-1', value: 'off' });
  });

  it('should not send anything when the session has no autopilot option (V2)', async () => {
    const setConfigOption = vi.fn();

    await ensureKiroSupervisedApproval({ setConfigOption }, 'sess-1', undefined);

    expect(setConfigOption).not.toHaveBeenCalled();
  });

  it('should not send anything when autopilot is already off', async () => {
    const setConfigOption = vi.fn();

    await ensureKiroSupervisedApproval({ setConfigOption }, 'sess-1', V3_SET_RESPONSE.configOptions);

    expect(setConfigOption).not.toHaveBeenCalled();
  });

  it('should fail with a descriptive error when the request is rejected', async () => {
    const setConfigOption = vi.fn().mockRejectedValue(new Error('Internal error'));

    await expect(ensureKiroSupervisedApproval({ setConfigOption }, 'sess-1', V3_NEW_SESSION_OPTIONS))
      .rejects.toThrow(/approval prompts could not be enabled.*Internal error/s);
  });

  it('should fail when the response still reports autopilot=on', async () => {
    const setConfigOption = vi.fn().mockResolvedValue({ configOptions: V3_NEW_SESSION_OPTIONS });

    await expect(ensureKiroSupervisedApproval({ setConfigOption }, 'sess-1', V3_NEW_SESSION_OPTIONS))
      .rejects.toThrow(/autopilot stayed "on"/);
  });
});

describe('resolveKiroPermission', () => {
  it('should select accept (allow_once), not always-accept, for V3 under auto-approve', () => {
    expect(resolveKiroPermission(V3_WRITE_FILE, 'unrestricted', true)).toEqual(selected('accept'));
  });

  it('should auto-approve a V3 turn_approval request under auto-approve', () => {
    expect(resolveKiroPermission(V3_TURN_APPROVAL, undefined, true)).toEqual(selected('accept'));
  });

  it('should approve a V3 turn_approval request in Accept file changes', () => {
    expect(resolveKiroPermission(V3_TURN_APPROVAL, undefined, false, true)).toEqual(selected('accept'));
  });

  it('should still ask for a V3 file write in Accept file changes (the preset removes it, not the client)', () => {
    expect(resolveKiroPermission(V3_WRITE_FILE, undefined, false, true).kind).toBe('ask');
  });

  it('should still cancel a turn_approval request under a read-only policy in Accept file changes', () => {
    expect(resolveKiroPermission(V3_TURN_APPROVAL, 'read-only', false, true)).toEqual(cancelled);
  });

  it('should ask the user instead of choosing a persistent option when no allow_once exists', () => {
    const request = { ...V3_WRITE_FILE, options: V3_WRITE_FILE.options.filter(o => o.kind === 'allow_always') };

    expect(resolveKiroPermission(request, undefined, true).kind).toBe('ask');
  });

  it.each(['passive', 'read-only'])('should cancel a V3 request under the %s tool policy', (policy) => {
    expect(resolveKiroPermission(V3_WRITE_FILE, policy, true)).toEqual(cancelled);
  });

  it('should offer each persistent V3 option once per scope, narrowest first', () => {
    const resolution = resolveKiroPermission(V3_WRITE_FILE_SCOPES, undefined, false);

    expect(resolution.kind === 'ask' && resolution.request.options.map(o => o.optionId)).toEqual([
      'accept',
      'always-accept:session', 'always-accept:workspace', 'always-accept:user',
      'reject',
      'always-reject:session', 'always-reject:workspace', 'always-reject:user',
    ]);
  });

  it('should hide persistent V3 options when the request lists no scopes', () => {
    const resolution = resolveKiroPermission(V3_WRITE_FILE, undefined, false);

    expect(resolution.kind === 'ask' && resolution.request.options.map(o => o.optionId))
      .toEqual(['accept', 'reject']);
  });

  it('should hide persistent V3 options when the request carries no consent', () => {
    const { consent: _consent, ...kiro } = V3_WRITE_FILE._meta!.kiro as Record<string, unknown>;
    const resolution = resolveKiroPermission({ ...V3_WRITE_FILE, _meta: { kiro } }, undefined, false);

    expect(resolution.kind === 'ask' && resolution.request.options.map(o => o.optionId))
      .toEqual(['accept', 'reject']);
  });

  it('should show a V3 turn_approval request in the approval UI in Safe mode', () => {
    const resolution = resolveKiroPermission(V3_TURN_APPROVAL, undefined, false);

    expect(resolution.kind === 'ask' && resolution.request.toolCall.title).toBe('Review changes');
  });

  it('should select allow_once for V2 under auto-approve', () => {
    expect(resolveKiroPermission(V2_REQUEST, undefined, true)).toEqual(selected('allow_once'));
  });

  it('should leave the V2 request and its allow_always option unchanged in Safe mode', () => {
    expect(resolveKiroPermission(V2_REQUEST, undefined, false)).toEqual({ kind: 'ask', request: V2_REQUEST });
  });

  it('should cancel a V2 request under the read-only tool policy', () => {
    expect(resolveKiroPermission(V2_REQUEST, 'read-only', false)).toEqual(cancelled);
  });
});
