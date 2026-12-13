// @test-ci {"inputs":["tests/fixtures/providers/kiro/acp/approval-v3-consent.jsonl"]}
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { ACPRequestPermissionRequest } from '@/providers/acp';
import { KiroToolCallMemory, presentKiroPermission } from '@/providers/kiro/execution/KiroApprovalDiff';

interface Frame {
  method: string;
  params: ACPRequestPermissionRequest | { update: unknown };
}

const FRAMES = fs
  .readFileSync(path.join(__dirname, '../../../../fixtures/providers/kiro/acp/approval-v3-consent.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map(line => JSON.parse(line) as Frame);
const rawInputUpdate = (FRAMES[0].params as { update: unknown }).update;
const writeFile = FRAMES[1].params as ACPRequestPermissionRequest;
const diffUpdate = (FRAMES[2].params as { update: unknown }).update;
const reviewChanges = FRAMES[3].params as ACPRequestPermissionRequest;

describe('presentKiroPermission', () => {
  it('should show the target file and the new content before a V3 write is approved', () => {
    const memory = new KiroToolCallMemory();
    memory.observe(rawInputUpdate);

    expect(presentKiroPermission(writeFile, memory).description).toContain('a.txt\n');
  });

  it('should mark that only the new content is known before the write', () => {
    const memory = new KiroToolCallMemory();
    memory.observe(rawInputUpdate);

    expect(presentKiroPermission(writeFile, memory).description).toBe(
      'a.txt\nOnly the new content is shown; the current content of the file is not.\n+ A',
    );
  });

  it('should show the streamed diff on the review request', () => {
    const memory = new KiroToolCallMemory();
    memory.observe(rawInputUpdate);
    memory.observe(diffUpdate);

    expect(presentKiroPermission(reviewChanges, memory).description).toBe('/workspace/project/a.txt\n+ A');
  });

  it('should keep the line breaks of the description', () => {
    const memory = new KiroToolCallMemory();
    memory.observe(diffUpdate);

    expect(presentKiroPermission(reviewChanges, memory).descriptionPreformatted).toBe(true);
  });

  it('should truncate a long change', () => {
    const memory = new KiroToolCallMemory();
    memory.observe({
      content: [{ newText: Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n'), path: 'big.txt', type: 'diff' }],
      sessionUpdate: 'tool_call_update',
      toolCallId: 'toolu_write',
    });

    expect(presentKiroPermission(reviewChanges, memory).description.split('\n')).toHaveLength(61);
  });

  it('should leave a V2 request as the plain title', () => {
    const { _meta: _ignored, ...v2 } = writeFile;
    const memory = new KiroToolCallMemory();
    memory.observe(rawInputUpdate);

    expect(presentKiroPermission(v2, memory)).toEqual({ description: 'Write File', toolName: 'Write File' });
  });
});
