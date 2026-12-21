import type { KiroPermissionRulesResult } from '@/providers/kiro/app/KiroPermissionRules';
import { createKiroPermissionRulesService } from '@/providers/kiro/app/KiroPermissionRules';
import type { KiroExecutionNativeConnection } from '@/providers/kiro/execution/KiroExecutionBackend';

import { runtimeHostFor } from '../../../../helpers/providerRuntimeHost';

const RULE = { capability: 'fs_write', effect: 'deny', match: ['/x'], scope: 'kiro', source: 'kiro-scope' };

function createService(options: {
  extension?: () => Promise<unknown>;
  loadFails?: boolean;
  knownSessions?: string[];
  sessionId?: string | undefined;
} = {}) {
  const calls: string[] = [];
  const service = createKiroPermissionRulesService(
    runtimeHostFor({ settings: {} }, 'kiro'),
    () => ('sessionId' in options ? options.sessionId : 's1'),
    {
      create: () => ({
        callExtension: async (method: string, params: { sessionId: string }) => {
          calls.push(`ext:${method}:${params.sessionId}`);
          return options.extension ? options.extension() : { rules: [RULE] };
        },
        initialize: async () => undefined,
        listSessions: async () => ({ sessions: (options.knownSessions ?? ['s1']).map(sessionId => ({ sessionId })) }),
        loadSession: async (request: { sessionId: string }) => {
          calls.push(`load:${request.sessionId}`);
          if (options.loadFails) throw new Error('Unknown session: s1');
          return {};
        },
        shutdown: async () => { calls.push('shutdown'); },
      } as unknown as KiroExecutionNativeConnection),
    },
    async () => ({ args: ['acp', '--agent-engine', 'v3'], engineFlagSupported: true }),
  );
  return { calls, service };
}

describe('createKiroPermissionRulesService', () => {
  it('should load the known session, ask for its rules and stop the process', async () => {
    const { calls, service } = createService();

    await service.load();

    expect(calls).toEqual(['load:s1', 'ext:_kiro/permissions/list:s1', 'shutdown']);
  });

  it('should return the parsed rules', async () => {
    const { service } = createService();

    const result = await service.load();

    expect(result).toEqual<KiroPermissionRulesResult>({ kind: 'rules', rules: [{ ...RULE, exclude: [] }] });
  });

  it('should answer noSession without starting a process when no session is known', async () => {
    const { calls, service } = createService({ sessionId: undefined });

    const result = await service.load();

    expect({ calls, result }).toEqual({ calls: [], result: { kind: 'noSession' } });
  });

  it('should answer noSession without loading when kiro-cli no longer lists the session', async () => {
    const { calls, service } = createService({ knownSessions: ['other'] });

    const result = await service.load();

    expect({ loaded: calls.some(call => call.startsWith('load:')), result }).toEqual({
      loaded: false, result: { kind: 'noSession' },
    });
  });

  it('should answer unexpected when the reply has another shape', async () => {
    const { service } = createService({ extension: async () => ({ nope: true }) });

    expect(await service.load()).toEqual({ kind: 'unexpected' });
  });

  it('should answer failed with the message when the method is rejected', async () => {
    const { service } = createService({ extension: async () => { throw new Error('Method not found'); } });

    expect(await service.load()).toEqual({ kind: 'failed', message: 'Method not found' });
  });

  it('should answer failed and still stop the process when the session cannot be loaded', async () => {
    const { calls, service } = createService({ loadFails: true });

    const result = await service.load();

    expect({ kind: result.kind, stopped: calls.includes('shutdown') }).toEqual({ kind: 'failed', stopped: true });
  });
});
