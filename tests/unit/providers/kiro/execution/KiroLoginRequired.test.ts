import * as fs from 'fs';
import * as path from 'path';

import { JSONRPCErrorResponse } from '@/core/rpc/JSONRPCTransport';
import { isLoginRequiredError } from '@/providers/kiro/execution/KiroExecutionSession';

// Frames captured from kiro-cli 3.10.2 (engine v2 and v3 answer identically) started with an
// empty HOME, i.e. without credentials.
function readUnauthenticatedError(): JSONRPCErrorResponse {
  const file = path.join(process.cwd(), 'tests/fixtures/providers/kiro/acp/unauthenticated.jsonl');
  const frames = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const { code, message } = frames.find(frame => frame.error).error;
  return new JSONRPCErrorResponse('session/new', code, message);
}

describe('isLoginRequiredError', () => {
  it('should detect the error kiro-cli returns when it is not logged in', () => {
    expect(isLoginRequiredError(readUnauthenticatedError())).toBe(true);
  });

  it('should not treat other JSON-RPC errors as a login problem', () => {
    expect(isLoginRequiredError(new JSONRPCErrorResponse('session/prompt', -32603, 'Internal error'))).toBe(false);
  });

  it('should not treat a plain Error as a login problem even with the same message', () => {
    expect(isLoginRequiredError(new Error('Authentication required'))).toBe(false);
  });
});
