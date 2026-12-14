import { Notice } from 'obsidian';

import type { SessionExportArtifact } from '@/core/execution';
import { createChatSessionActions } from '@/features/chat/session-actions/ChatSessionActions';
import { saveExportFile } from '@/features/chat/session-actions/saveExportFile';
import type { AssembledTabRuntime } from '@/features/chat/tabs/types';

vi.mock('@/features/chat/session-actions/saveExportFile', () => ({ saveExportFile: vi.fn() }));

function createTab() {
  const artifact: SessionExportArtifact = { filePath: '/tmp/kiro-exports-x/kiro-session-1.zip', discard: vi.fn(async () => {}) };
  const coordinator = {
    availableSessionActions: ['compact', 'export'],
    compactSession: vi.fn(async () => ({ usage: { contextTokens: 0, contextWindow: 0, inputTokens: 0, percentage: 1 } })),
    exportSession: vi.fn(async () => artifact),
  };
  const state = { reportUsage: vi.fn() };
  const tab = { executionCoordinator: coordinator, state } as unknown as AssembledTabRuntime;
  return { artifact, coordinator, state, tab };
}

beforeEach(() => {
  vi.mocked(Notice).mockClear();
  vi.mocked(saveExportFile).mockReset();
});

describe('createChatSessionActions', () => {
  it('should show the usage reported after compaction', async () => {
    const { state, tab } = createTab();
    await createChatSessionActions(tab).compact();
    expect(state.reportUsage).toHaveBeenCalledWith(expect.objectContaining({ percentage: 1 }));
  });

  it('should report a failed compaction in a notice and keep the old usage', async () => {
    const { coordinator, state, tab } = createTab();
    coordinator.compactSession.mockRejectedValueOnce(new Error('boom'));
    await createChatSessionActions(tab).compact();
    expect({ usage: state.reportUsage.mock.calls.length, notice: vi.mocked(Notice).mock.calls.at(-1)?.[0] })
      .toEqual({ usage: 0, notice: expect.stringContaining('boom') });
  });

  it('should discard the temporary export after the user saved it', async () => {
    const { artifact, tab } = createTab();
    vi.mocked(saveExportFile).mockResolvedValueOnce(true);
    await createChatSessionActions(tab).export();
    expect(artifact.discard).toHaveBeenCalledTimes(1);
  });

  it('should discard the temporary export when the user cancels the save', async () => {
    const { artifact, tab } = createTab();
    vi.mocked(saveExportFile).mockResolvedValueOnce(false);
    await createChatSessionActions(tab).export();
    expect(artifact.discard).toHaveBeenCalledTimes(1);
  });

  it('should discard the temporary export when saving fails', async () => {
    const { artifact, tab } = createTab();
    vi.mocked(saveExportFile).mockRejectedValueOnce(new Error('disk full'));
    await createChatSessionActions(tab).export();
    expect(artifact.discard).toHaveBeenCalledTimes(1);
  });
});
