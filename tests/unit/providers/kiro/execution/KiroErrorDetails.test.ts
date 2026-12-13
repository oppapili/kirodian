import { JSONRPCErrorResponse } from '@/core/rpc/JSONRPCTransport';
import { describeErrorResponse } from '@/providers/kiro/execution/KiroExecutionSession';

describe('describeErrorResponse', () => {
  it('should serialize the code, message and data of a JSON-RPC error with data', () => {
    const error = new JSONRPCErrorResponse('session/prompt', -32603, 'Internal error', {
      details: 'Ext method "x" has no persistence classification',
    });

    expect(JSON.parse(describeErrorResponse(error)!)).toEqual({
      code: -32603,
      message: 'Internal error',
      data: { details: 'Ext method "x" has no persistence classification' },
    });
  });

  it('should return undefined when the JSON-RPC error has no data', () => {
    expect(describeErrorResponse(new JSONRPCErrorResponse('session/prompt', -32603, 'Internal error'))).toBeUndefined();
  });

  it('should return undefined for an error that is not a JSON-RPC response', () => {
    expect(describeErrorResponse(new Error('boom'))).toBeUndefined();
  });

  it('should truncate a very long payload', () => {
    const error = new JSONRPCErrorResponse('m', -1, 'x', { details: 'a'.repeat(10_000) });

    expect(describeErrorResponse(error)!.length).toBeLessThan(4100);
  });
});
