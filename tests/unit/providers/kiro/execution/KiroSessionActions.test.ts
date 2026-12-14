import type { ACPInitializeResponse } from '@/providers/acp';
import {
  assertKiroCompactSucceeded,
  parseKiroExportResult,
  readKiroExtensionMethods,
  resolveKiroSessionActions,
} from '@/providers/kiro/execution/KiroSessionActions';

// Shape captured from kiro-cli 3.10.2 (V3) `initialize` after login, reduced to the advertised methods.
function initializeResponse(extensionMethods?: unknown): ACPInitializeResponse {
  return {
    protocolVersion: 1,
    agentCapabilities: { _meta: { kiro: { checkpoints: true, ...(extensionMethods ? { extensionMethods } : {}) } } },
  };
}

describe('readKiroExtensionMethods', () => {
  it('should read the methods V3 advertises', () => {
    const methods = readKiroExtensionMethods(initializeResponse(['_kiro/session/compact', '_kiro/memory/list']));
    expect([...methods]).toEqual(['_kiro/session/compact', '_kiro/memory/list']);
  });

  it('should return no methods for a V2 response without `_meta.kiro`', () => {
    expect(readKiroExtensionMethods({ protocolVersion: 1, agentCapabilities: {} }).size).toBe(0);
  });

  it('should return no methods when the connection gave no response', () => {
    expect(readKiroExtensionMethods(undefined).size).toBe(0);
  });

  it('should ignore a malformed method list', () => {
    expect(readKiroExtensionMethods(initializeResponse('_kiro/session/compact')).size).toBe(0);
  });
});

describe('resolveKiroSessionActions', () => {
  it.each([
    [['_kiro/session/compact', '_kiro/session/export', '_kiro/session/context'], ['compact', 'export']],
    [['_kiro/session/export'], ['export']],
    [['_kiro/session/compact'], ['compact']],
    [['_kiro/session/context'], []],
    [[], []],
  ])('should offer only advertised methods: %j', (methods, expected) => {
    expect(resolveKiroSessionActions(new Set(methods))).toEqual(expected);
  });
});

describe('assertKiroCompactSucceeded', () => {
  it('should accept the confirmed response', () => {
    expect(() => assertKiroCompactSucceeded({ success: true })).not.toThrow();
  });

  it.each([{ success: false }, null, 'ok'])('should reject %j', result => {
    expect(() => assertKiroCompactSucceeded(result)).toThrow('did not confirm');
  });
});

describe('parseKiroExportResult', () => {
  it('should return the exported file path', () => {
    const path = '/tmp/kiro-exports-AbC123/kiro-session-sess_1.zip';
    expect(parseKiroExportResult({ success: true, filePath: path }).filePath).toBe(path);
  });

  it.each([
    { success: false, filePath: '/tmp/kiro-exports-AbC123/kiro-session-sess_1.zip' },
    { success: true },
    { success: true, filePath: '/home/user/notes/kiro-session-sess_1.zip' },
    { success: true, filePath: '/tmp/kiro-exports-AbC123/notes.md' },
  ])('should refuse %j so discard can never delete another file', result => {
    expect(() => parseKiroExportResult(result)).toThrow('did not return an export file');
  });
});
