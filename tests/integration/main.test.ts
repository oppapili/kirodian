import { DEFAULT_CLAUDIAN_SETTINGS as DEFAULT_SETTINGS } from '@test/helpers/defaultSettings';
import { partialMock } from '@test/helpers/partialMock';
import { testClock } from '@test/helpers/testClock';
import { type App, Notice, type PluginManifest, TFile, TFolder } from 'obsidian';
import type { Mock, MockInstance } from 'vitest';

import type { ConversationRepository } from '@/app/conversations/ConversationRepository';
import { PinnedLinkedContentPathCoordinator } from '@/app/settings/PinnedLinkedContentPathCoordinator';
import type { ConversationPersistenceStore } from '@/app/storage/ConversationPersistenceStore';
import type { SessionMetadataReadResult } from '@/app/storage/SessionStorage';
import { SessionStorage } from '@/app/storage/SessionStorage';
import type { SharedStorageService } from '@/app/storage/SharedStorageService';
import type { ClaudianChatFeatureHost } from '@/composition/ClaudianFeatureHosts';
import type { ClaudianViews } from '@/composition/ClaudianViews';
import { getDeviceSessionsPath } from '@/core/bootstrap/storagePaths';
import { getInstallationKey as getHostnameKey } from '@/core/device/InstallationKey';
import { ProviderRegistry } from '@/core/providers/ProviderRegistry';
import { ProviderSettingsCoordinator } from '@/core/providers/ProviderSettingsCoordinator';
import { ProviderWorkspaceRegistry } from '@/core/providers/ProviderWorkspaceRegistry';
import type { ProviderWorkspaceServices } from '@/core/providers/types';
import { type ClaudianSettings, type SessionMetadata, VIEW_TYPE_CLAUDIAN } from '@/core/types';
import { ZenModeController } from '@/features/chat/zen/ZenModeController';
import { registerBuiltInProviders } from '@/providers';
import { computeKiroEnvironmentHash } from '@/providers/kiro/env/KiroSettingsReconciler';
import {
  getKiroProviderSettings,
  updateCurrentKiroCatalog,
  updateKiroProviderSettings,
} from '@/providers/kiro/settings';

/**
 * Populate the kiro catalog so a selected model survives model reconciliation.
 * kiro's `ownsModel` only keeps a selection that the live catalog advertises; an
 * empty catalog (the default under test) drops any selection. The id is kept as
 * `kiro/<rawId>` by the kiro model-selection encoding.
 */
function seedKiroModel(plugin: { settings: Record<string, unknown> }, rawId: string): void {
  updateCurrentKiroCatalog(plugin.settings, {
    defaultModelId: null,
    fingerprint: 'test-fingerprint',
    refreshedAt: 0,
    models: [{
      rawId,
      displayName: rawId,
      description: '',
      reasoningEfforts: [],
      supportsReasoning: false,
    }],
  });
  updateKiroProviderSettings(plugin.settings, { enabled: true, visibleModels: [rawId] });
}

// Mock fs for ClaudianService
vi.mock('fs');

// Kiro is the default provider, so conversations without an explicit providerId
// hydrate through the kiro native-history resolver, which reads the real fs sync
// API directly. Under `vi.mock('fs')` those reads return undefined and crash
// path containment during onload. Resolve no native session directory so
// hydration is a no-op (the production path when no native history file exists).
vi.mock('@/providers/kiro/history/KiroHistoryPathResolver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/providers/kiro/history/KiroHistoryPathResolver')>()),
  resolveKiroSessionDirectory: () => null,
}));

// Now import the plugin after mocking
import ClaudianPlugin from '@/main';

/** The App surface the plugin touches, as the mocks the tests configure. */
interface MockApp {
  vault: {
    configDir: string;
    on: Mock;
    getAbstractFileByPath?: Mock;
    adapter: {
      basePath: string;
      exists: Mock;
      read: Mock;
      write: Mock;
      remove: Mock;
      mkdir: Mock;
      list: Mock;
      stat: Mock;
      rename: Mock;
    };
  };
  workspace: {
    layoutReady: boolean;
    detachLeavesOfType: Mock;
    on: Mock;
    offref: Mock;
    onLayoutReady: Mock;
    getLeavesOfType: Mock;
    getMostRecentLeaf: Mock;
    getActiveViewOfType: Mock;
    getRightLeaf: Mock;
    getLeftLeaf: Mock;
    getLeaf: Mock;
    setActiveLeaf: Mock;
    revealLeaf: Mock;
    trigger: Mock;
  };
}

type ChatView = ReturnType<ClaudianViews['getAllViews']>[number];

// The obsidian mock's file classes take their path as a constructor argument.
const MockTFile = TFile as new (path: string) => TFile;
const MockTFolder = TFolder as new (path: string) => TFolder;

describe('ClaudianPlugin', () => {
  let plugin: ClaudianPlugin;
  let pluginInstances: ClaudianPlugin[];
  let mockApp: MockApp;
  let mockManifest: PluginManifest;

  function createPlugin(): ClaudianPlugin {
    const instance = new ClaudianPlugin(partialMock<App>(mockApp), mockManifest);
    pluginInstances.push(instance);
    return instance;
  }

  // The awaited work stays pending, so any completion proves onload does not await it.
  // The bound only limits how long a regression takes to report, not how fast onload runs.
  async function completesWhilePending(promise: Promise<unknown>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise.then(() => true),
        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2_000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function getRegisteredCommand(commandId: string) {
    const call = (plugin.addCommand as Mock).mock.calls.find(
      ([config]) => config.id === commandId,
    );

    if (!call) {
      throw new Error(`Command ${commandId} was not registered`);
    }

    return call[0];
  }

  function chatHostOf(target: ClaudianPlugin = plugin): ClaudianChatFeatureHost {
    return (target as unknown as { chatHost: ClaudianChatFeatureHost }).chatHost;
  }

  function viewsOf(target: ClaudianPlugin = plugin): ClaudianViews {
    return (target as unknown as { views: ClaudianViews }).views;
  }

  function storageOf(target: ClaudianPlugin = plugin): SharedStorageService {
    return (target as unknown as { storage: SharedStorageService }).storage;
  }

  function repositoryOf(target: ClaudianPlugin = plugin): ConversationRepository {
    return chatHostOf(target).executionPersistence;
  }

  function getConversationPersistence(
    target: ClaudianPlugin,
  ): ConversationPersistenceStore {
    return (
      storageOf(target) as SharedStorageService & {
        conversationPersistence: ConversationPersistenceStore;
      }
    ).conversationPersistence;
  }

  function mockMetadataSources(
    ...metadata: Array<{
      id: string;
      providerId: 'kiro' | 'kiro';
      title: string;
      createdAt: number;
      lastActivityAt: number;
      [key: string]: unknown;
    }>
  ): MockInstance {
    const metadataById = new Map(metadata.map(item => [item.id, item]));
    return vi.spyOn(SessionStorage.prototype, 'load')
      .mockImplementation(async (id) => {
        const item = metadataById.get(id);
        return item
          ? { metadata: item, needsMigration: false, source: 'device' as const }
          : null;
      });
  }

  function deviceMetadataRecords(
    ...metadata: SessionMetadata[]
  ): SessionMetadataReadResult[] {
    return metadata.map(item => ({
      metadata: item,
      needsMigration: false,
      source: 'device',
    }));
  }

  function installVaultFiles(initialFiles: Record<string, string>): Map<string, string> {
    const files = new Map(Object.entries(initialFiles));
    const folders = new Set<string>(['.claudian']);
    mockApp.vault.adapter.exists.mockImplementation(async (path: string) => (
      files.has(path) || folders.has(path)
    ));
    mockApp.vault.adapter.read.mockImplementation(async (path: string) => {
      const content = files.get(path);
      if (content === undefined) {
        throw new Error(`Missing test file: ${path}`);
      }
      return content;
    });
    mockApp.vault.adapter.write.mockImplementation(async (path: string, content: string) => {
      files.set(path, content);
    });
    mockApp.vault.adapter.remove.mockImplementation(async (path: string) => {
      files.delete(path);
    });
    mockApp.vault.adapter.mkdir.mockImplementation(async (path: string) => {
      folders.add(path);
    });
    return files;
  }

  // Post-load defaults when the store is empty. loadSettings returns the stored
  // baseline (DEFAULT_SETTINGS) verbatim when no saved data exists: it does not
  // The committed defaults after load/startup, which projects the active
  // provider's state. kiro is the sole visible provider and defaults to enabled
  // (#88), so an empty store resolves `settingsProvider` to kiro, projects its
  // normal permission mode and default model into the per-provider maps, and
  // computes its environment hash. The hash is environment-derived, so it is
  // matched loosely to stay stable across CI hosts.
  function expectedDefaultSettings(): Record<string, unknown> {
    const defaults = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
    const providerConfigs = defaults.providerConfigs as Record<string, Record<string, unknown>>;
    delete defaults.effortLevel;
    return {
      ...defaults,
      settingsProvider: 'kiro',
      permissionMode: 'normal',
      savedProviderModel: { kiro: 'haiku' },
      savedProviderPermissionMode: { kiro: 'normal' },
      providerConfigs: {
        ...providerConfigs,
        kiro: { ...providerConfigs.kiro, environmentHash: expect.any(String) },
      },
    };
  }

  beforeEach(() => {
    vi.stubGlobal('activeDocument', new EventTarget());
    pluginInstances = [];
    // Reset mocks
    vi.restoreAllMocks();
    vi.clearAllMocks();

    mockApp = {
      vault: {
        configDir: '.obsidian',
        on: vi.fn().mockReturnValue({ id: 'vault-event' }),
        adapter: {
          basePath: '/test/vault',
          exists: vi.fn().mockResolvedValue(false),
          read: vi.fn().mockResolvedValue(''),
          write: vi.fn().mockResolvedValue(undefined),
          remove: vi.fn().mockResolvedValue(undefined),
          mkdir: vi.fn().mockResolvedValue(undefined),
          list: vi.fn().mockResolvedValue({ files: [], folders: [] }),
          stat: vi.fn().mockResolvedValue(null),
          rename: vi.fn().mockResolvedValue(undefined),
        },
      },
      workspace: {
        layoutReady: true,
        detachLeavesOfType: vi.fn(),
        on: vi.fn().mockReturnValue({ id: 'workspace-event' }),
        offref: vi.fn(),
        onLayoutReady: vi.fn(),
        getLeavesOfType: vi.fn().mockReturnValue([]),
        getMostRecentLeaf: vi.fn().mockReturnValue(null),
        getActiveViewOfType: vi.fn().mockReturnValue(null),
        getRightLeaf: vi.fn().mockReturnValue({
          setViewState: vi.fn().mockResolvedValue(undefined),
        }),
        getLeftLeaf: vi.fn().mockReturnValue({
          setViewState: vi.fn().mockResolvedValue(undefined),
        }),
        getLeaf: vi.fn().mockReturnValue({
          setViewState: vi.fn().mockResolvedValue(undefined),
        }),
        setActiveLeaf: vi.fn(),
        revealLeaf: vi.fn(),
        trigger: vi.fn(),
      },
    };

    mockManifest = partialMock<PluginManifest>({
      id: 'kirodian',
      name: 'Claudian',
      version: '0.1.0',
    });

    // Create plugin instance with mocked app
    plugin = createPlugin();
    (plugin.loadData as Mock).mockResolvedValue({});
  });

  it('publishes committed presentation settings to every view after persistence', async () => {
    await plugin.onload();
    const views = createPublishedViews();
    const viewsSpy = vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue(views as never);
    const zenReconcile = vi.spyOn(ZenModeController.prototype, 'reconcile');
    let finish!: () => void;
    let started!: () => void;
    const writing = new Promise<void>(resolve => { started = resolve; });
    const persist = vi.spyOn(storageOf(plugin), 'saveClaudianSettings').mockImplementationOnce(async () => {
      started();
      await new Promise<void>(resolve => { finish = resolve; });
    });
    try {
      const change = chatHostOf(plugin).mutateSettings(settings => {
        settings.showMessageTimestamps = !settings.showMessageTimestamps;
        settings.enableDualPane = !settings.enableDualPane;
        settings.hiddenCommands = ['test-command'];
        settings.customContextLimits = { test: 1000 };
        settings.enableZenMode = !settings.enableZenMode;
      });
      await writing;
      for (const view of views) {
        for (const refresh of Object.values(view)) expect(refresh).not.toHaveBeenCalled();
      }
      expect(zenReconcile).not.toHaveBeenCalled();
      finish();
      await change;
      for (const view of views) {
        const { notifyConversationListChanged, ...presentationRefreshes } = view;
        for (const refresh of Object.values(presentationRefreshes)) expect(refresh).toHaveBeenCalledTimes(1);
        expect(notifyConversationListChanged).not.toHaveBeenCalled();
      }
      expect(zenReconcile).toHaveBeenCalledTimes(1);
      persist.mockRejectedValueOnce(new Error('disk unavailable'));
      await expect(chatHostOf(plugin).mutateSettings(settings => {
        settings.showMessageTimestamps = !settings.showMessageTimestamps;
      })).rejects.toThrow('disk unavailable');
      for (const view of views) expect(view.refreshMessageTimestamps).toHaveBeenCalledTimes(1);
      persist.mockResolvedValueOnce(undefined);
      views[0].refreshModelSelector.mockImplementationOnce(() => { throw new Error('view detached'); });
      await expect(chatHostOf(plugin).mutateSettings(settings => { settings.customContextLimits = { test: 2000 }; }))
        .rejects.toThrow('post-commit');
      expect(views[1].refreshModelSelector).toHaveBeenCalledTimes(2);
      expect(chatHostOf(plugin).getCommittedSettings().customContextLimits).toEqual({ test: 2000 });
    } finally {
      viewsSpy.mockRestore();
      zenReconcile.mockRestore();
      persist.mockRestore();
    }
  });

  function createPublishedViews() {
    return [0, 1].map(() => ({
      refreshMessageTimestamps: vi.fn(), refreshDualPaneLayout: vi.fn(),
      updateHiddenCommands: vi.fn(), refreshModelSelector: vi.fn(),
      notifyConversationListChanged: vi.fn(),
    }));
  }

  it.each([
    ['organization', (settings: ClaudianSettings) => { settings.sessionManagerOrganization = 'linked-content'; }],
    ['sort', (settings: ClaudianSettings) => { settings.sessionManagerSort = 'created'; }],
  ])('refreshes every view\'s session list when only session %s changes', async (_name, mutation) => {
    await plugin.onload();
    const views = createPublishedViews();
    const viewsSpy = vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue(views as never);
    const persist = vi.spyOn(storageOf(plugin), 'saveClaudianSettings').mockResolvedValueOnce(undefined);
    try {
      await chatHostOf(plugin).mutateSettings(mutation);
      for (const view of views) {
        const { notifyConversationListChanged, ...presentationRefreshes } = view;
        expect(notifyConversationListChanged).toHaveBeenCalledTimes(1);
        for (const refresh of Object.values(presentationRefreshes)) expect(refresh).not.toHaveBeenCalled();
      }
    } finally {
      viewsSpy.mockRestore();
      persist.mockRestore();
    }
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const instance of pluginInstances) {
      instance.onunload();
    }
    await Promise.allSettled(pluginInstances.map(instance => (
      (instance as unknown as { applicationShutdownPromise?: Promise<void> })
        .applicationShutdownPromise
    )));
  });

  describe('onload', () => {
    it.each(['run', 'before-layout', 'before-timer'])('defers obsolete input cleanup until after layout and respects unload: %s', async mode => {
      const inputPath = '.obsidian/plugins/kirodian/sessions/old.inputs.json';
      const files = installVaultFiles({ [inputPath]: '{}' });
      await mockApp.vault.adapter.mkdir('.obsidian/plugins/kirodian/sessions');
      mockApp.vault.adapter.list.mockResolvedValue({ files: [inputPath], folders: [] });
      await plugin.onload();
      expect(files.has(inputPath)).toBe(true);
      if (mode === 'before-layout') plugin.onunload();
      for (const [ready] of mockApp.workspace.onLayoutReady.mock.calls) { ready(); ready(); }
      if (mode === 'before-timer') plugin.onunload();
      await new Promise(resolve => setTimeout(resolve, 5));
      await plugin['sessionInputCleanup'];
      expect(files.has(inputPath)).toBe(mode !== 'run');
    });

    it('joins an admitted input deletion on unload and leaves remaining inputs for the next launch', async () => {
      const inputs = ['.obsidian/plugins/kirodian/sessions/first.inputs.json', '.obsidian/plugins/kirodian/sessions/second.inputs.json'];
      const files = installVaultFiles(Object.fromEntries(inputs.map(file => [file, '{}'])));
      await mockApp.vault.adapter.mkdir('.obsidian/plugins/kirodian/sessions');
      mockApp.vault.adapter.list.mockResolvedValue({ files: inputs, folders: [] });
      let entered!: () => void;
      const deleting = new Promise<void>(resolve => { entered = resolve; });
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      mockApp.vault.adapter.remove.mockImplementation(async (file: string) => {
        entered();
        await gate;
        files.delete(file);
      });
      await plugin.onload();
      for (const [ready] of mockApp.workspace.onLayoutReady.mock.calls) ready();
      await deleting;
      plugin.onunload();
      let stopped = false;
      const shutdownPromise = plugin['applicationShutdownPromise'];
      if (!shutdownPromise) throw new Error('Expected the application shutdown to be in progress');
      const shutdown = shutdownPromise.then(() => { stopped = true; });
      try {
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(stopped).toBe(false);
      } finally {
        release();
        await shutdown;
      }
      expect(files.has(inputs[0])).toBe(false);
      expect(files.has(inputs[1])).toBe(true);
      expect(mockApp.vault.adapter.remove).toHaveBeenCalledTimes(1);
    });

    it('retries a failed deferred input cleanup on the next launch', async () => {
      const inputPath = '.obsidian/plugins/kirodian/sessions/old.inputs.json';
      const files = installVaultFiles({ [inputPath]: '{}' });
      await mockApp.vault.adapter.mkdir('.obsidian/plugins/kirodian/sessions');
      mockApp.vault.adapter.list.mockResolvedValue({ files: [inputPath], folders: [] });
      mockApp.vault.adapter.remove.mockRejectedValueOnce(new Error('Storage unavailable'));
      await plugin.onload();
      for (const [ready] of mockApp.workspace.onLayoutReady.mock.calls) ready();
      await new Promise(resolve => setTimeout(resolve, 5));
      await plugin['sessionInputCleanup'];
      expect(files.has(inputPath)).toBe(true);
      expect(Notice).toHaveBeenCalledWith('Failed to clean up obsolete session files; will retry next launch');
      plugin.onunload();
      await plugin['applicationShutdownPromise'];
      mockApp.workspace.onLayoutReady.mockClear();
      const nextPlugin = createPlugin();
      await nextPlugin.onload();
      for (const [ready] of mockApp.workspace.onLayoutReady.mock.calls) ready();
      await new Promise(resolve => setTimeout(resolve, 5));
      await nextPlugin['sessionInputCleanup'];
      expect(files.has(inputPath)).toBe(false);
    });

    it('should initialize settings with defaults', async () => {
      await plugin.onload();

      expect(plugin.settings).toBeDefined();
      // A fresh install resolves to kiro (the sole visible provider, #88), whose
      // default permission mode is Normal.
      expect(plugin.settings.permissionMode).toBe('normal');
      expect(plugin.settings.hiddenCommands).toEqual(DEFAULT_SETTINGS.hiddenCommands);
    });

    // Note: With multi-tab, agentService is per-tab via TabManager, not on plugin

    it('should register the view', async () => {
      await plugin.onload();

      expect((plugin.registerView as Mock)).toHaveBeenCalledWith(
        VIEW_TYPE_CLAUDIAN,
        expect.any(Function)
      );
    });

    it('registers the file explorer context menu', async () => {
      await plugin.onload();

      expect(mockApp.workspace.on).toHaveBeenCalledWith(
        'file-menu',
        expect.any(Function),
      );
      expect(plugin.registerEvent).toHaveBeenCalledWith({ id: 'workspace-event' });
    });

    it('does not preload legacy tab metadata before a view claims migration', async () => {
      type EmptyMetadataScan = {
        records: [];
        complete: true;
        invalidMetadataCount: 0;
      };
      let finishHistoryScan!: (value: EmptyMetadataScan) => void;
      const historyScan = new Promise<EmptyMetadataScan>((resolve) => {
        finishHistoryScan = resolve;
      });
      const restoredMetadata = {
        id: 'restored-conversation',
        providerId: 'kiro' as const,
        title: 'Restored conversation',
        createdAt: 1,
        lastActivityAt: 2,
      };
      const listSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockReturnValue(historyScan);
      const loadSourceSpy = vi.spyOn(SessionStorage.prototype, 'load')
        .mockResolvedValue({
          metadata: restoredMetadata,
          needsMigration: false,
          source: 'device',
        });
      (plugin.loadData as Mock).mockResolvedValue({
        tabManagerState: {
          openTabs: [{ tabId: 'tab-1', conversationId: restoredMetadata.id }],
          activeTabId: 'tab-1',
        },
      });

      const onloadPromise = plugin.onload();
      const completedBeforeHistoryScan = await completesWhilePending(onloadPromise);
      finishHistoryScan({ records: [], complete: true, invalidMetadataCount: 0 });
      await onloadPromise;
      const cachedConversation = chatHostOf(plugin).getCachedConversation(restoredMetadata.id);
      const didLoadRestoredMetadata = loadSourceSpy.mock.calls.some(
        ([id]) => id === restoredMetadata.id,
      );
      listSpy.mockRestore();
      loadSourceSpy.mockRestore();

      expect(completedBeforeHistoryScan).toBe(true);
      expect(didLoadRestoredMetadata).toBe(false);
      expect(cachedConversation).toBeNull();
    });

    it('loads metadata requested by a view-scoped tab workspace', async () => {
      const restoredMetadata = {
        id: 'view-restored-conversation',
        providerId: 'kiro' as const,
        title: 'View restored conversation',
        createdAt: 1,
        lastActivityAt: 2,
      };
      const loadSourceSpy = mockMetadataSources(restoredMetadata);

      await plugin.onload();
      expect(chatHostOf(plugin).getCachedConversation(restoredMetadata.id)).toBeNull();

      await chatHostOf(plugin).ensureConversationMetadataLoaded([restoredMetadata.id]);

      expect(chatHostOf(plugin).getCachedConversation(restoredMetadata.id)?.title)
        .toBe(restoredMetadata.title);
      expect(loadSourceSpy).toHaveBeenCalledWith(restoredMetadata.id);
      loadSourceSpy.mockRestore();
    });

    it('publishes the remaining conversation metadata after layout readiness', async () => {
      const layoutCallbacks: Array<() => void> = [];
      const backgroundMetadata = {
        id: 'background-conversation',
        providerId: 'kiro' as const,
        title: 'Background conversation',
        createdAt: 1,
        lastActivityAt: 2,
      };
      mockApp.workspace.onLayoutReady = vi.fn((callback: () => void) => {
        layoutCallbacks.push(callback);
      });
      const listSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockResolvedValue({
          records: deviceMetadataRecords(backgroundMetadata),
          complete: true,
          invalidMetadataCount: 0,
        });
      const loadSourceSpy = mockMetadataSources(backgroundMetadata);

      await plugin.onload();
      const beforeLayoutReady = chatHostOf(plugin).getCachedConversation(backgroundMetadata.id);
      for (const ready of layoutCallbacks) ready();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        if (chatHostOf(plugin).getCachedConversation(backgroundMetadata.id)) break;
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      const afterBackgroundLoad = chatHostOf(plugin).getCachedConversation(backgroundMetadata.id);
      const listCallCount = listSpy.mock.calls.length;
      listSpy.mockRestore();
      loadSourceSpy.mockRestore();

      expect(beforeLayoutReady).toBeNull();
      expect(listCallCount).toBe(1);
      expect(afterBackgroundLoad?.title).toBe(backgroundMetadata.title);
    });

    it('does not start the background metadata scan when unloaded before the scheduled load runs', async () => {
      const layoutCallbacks: Array<() => void> = [];
      mockApp.workspace.onLayoutReady = vi.fn((callback: () => void) => {
        layoutCallbacks.push(callback);
      });
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockResolvedValue({ records: [], complete: true, invalidMetadataCount: 0 });

      await plugin.onload();
      for (const ready of layoutCallbacks) ready();
      plugin.onunload();
      await new Promise(resolve => setTimeout(resolve, 5));
      const scanCallCount = scanSpy.mock.calls.length;
      scanSpy.mockRestore();

      expect(scanCallCount).toBe(0);
    });

    it('publishes an unavailable Claude selection without silently persisting a fallback', async () => {
      const deferredMetadata = {
        id: 'deferred-retired-model',
        providerId: 'kiro' as const,
        title: 'Deferred retired model',
        createdAt: 1,
        lastActivityAt: 2,
        selectedModel: 'claude-code/retired-model',
      };
      await plugin.onload();
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockImplementation(async (options) => {
          options?.onBatch?.(deviceMetadataRecords(deferredMetadata));
          return {
            records: deviceMetadataRecords(deferredMetadata),
            complete: true,
            invalidMetadataCount: 0,
          };
        });
      const loadSourceSpy = mockMetadataSources(deferredMetadata);
      const notifyConversationListChanged = vi.fn();
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        notifyConversationListChanged,
      })]);
      const saveSpy = vi.spyOn(getConversationPersistence(plugin), 'saveMetadata');
      await plugin['sessionMetadata']['loadRemaining']();
      expect(chatHostOf(plugin).getCachedConversation(deferredMetadata.id)?.selectedModel).toBe('claude-code/retired-model');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(notifyConversationListChanged).toHaveBeenCalledTimes(1);
      scanSpy.mockRestore();
      loadSourceSpy.mockRestore();
      saveSpy.mockRestore();
    });

    it('recovers missing model metadata after the background session scan', async () => {
      await plugin.onload();
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockResolvedValue({
          records: [],
          complete: true,
          invalidMetadataCount: 0,
        });
      const repository = repositoryOf(plugin);
      const recoverySpy = vi.spyOn(repository, 'recoverMissingSelectedModels')
        .mockResolvedValue([]);

      await plugin['sessionMetadata']['loadRemaining']();

      expect(recoverySpy).toHaveBeenCalledTimes(1);

      scanSpy.mockRestore();
      recoverySpy.mockRestore();
    });

    it('preserves restored and deferred sessions for a reload-policy environment change', async () => {
      const restoredMetadata = {
        id: 'restored-reload-session',
        providerId: 'kiro' as const,
        title: 'Restored reload session',
        createdAt: 1,
        lastActivityAt: 3,
        sessionId: 'restored-session-id',
        providerState: { providerSessionId: 'restored-provider-session-id' },
      };
      const deferredMetadata = {
        id: 'deferred-reload-session',
        providerId: 'kiro' as const,
        title: 'Deferred reload session',
        createdAt: 1,
        lastActivityAt: 2,
        sessionId: 'deferred-session-id',
        providerState: { providerSessionId: 'deferred-provider-session-id' },
      };
      (plugin.loadData as Mock).mockResolvedValue({
        tabManagerState: {
          openTabs: [{ tabId: 'tab-1', conversationId: restoredMetadata.id }],
          activeTabId: 'tab-1',
        },
      });
      const loadSpy = vi.spyOn(SessionStorage.prototype, 'loadMetadata')
        .mockResolvedValue(restoredMetadata);
      const listSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockImplementation(async (options) => {
          options?.onBatch?.(deviceMetadataRecords(restoredMetadata, deferredMetadata));
          return {
            records: deviceMetadataRecords(restoredMetadata, deferredMetadata),
            complete: true,
            invalidMetadataCount: 0,
          };
        });
      const loadSourceSpy = mockMetadataSources(
        restoredMetadata,
        deferredMetadata,
      );
      // kiro's reconciler already declares `environmentSessionPolicy: 'reload'`,
      // so an environment change reloads sessions instead of invalidating them.
      const kiroReconciler = ProviderRegistry.getSettingsReconciler('kiro');
      const reconcileSpy = vi.spyOn(kiroReconciler, 'reconcileModelWithEnvironment')
        .mockReturnValue({ changed: true, sessionPolicy: 'reload' });

      try {
        await plugin.onload();
        await plugin['sessionMetadata']['loadRemaining']();
      } finally {
        reconcileSpy.mockRestore();
        loadSpy.mockRestore();
        listSpy.mockRestore();
        loadSourceSpy.mockRestore();
      }

      expect(chatHostOf(plugin).getCachedConversation(restoredMetadata.id)).toEqual(expect.objectContaining({
        sessionId: 'restored-session-id',
        providerState: { providerSessionId: 'restored-provider-session-id' },
      }));
      expect(chatHostOf(plugin).getCachedConversation(deferredMetadata.id)).toEqual(expect.objectContaining({
        sessionId: 'deferred-session-id',
        providerState: { providerSessionId: 'deferred-provider-session-id' },
      }));
      expect(plugin.settings.pendingProviderSessionInvalidations.kiro).toBeUndefined();
    });

    it('does not persist a background metadata shell deleted before reconciliation', async () => {
      let finishScan!: () => void;
      let markBatchPublished!: () => void;
      const scanRelease = new Promise<void>((resolve) => {
        finishScan = resolve;
      });
      const batchPublished = new Promise<void>((resolve) => {
        markBatchPublished = resolve;
      });
      const backgroundMetadata = {
        id: 'deleted-background-conversation',
        providerId: 'kiro' as const,
        title: 'Deleted background conversation',
        createdAt: 1,
        lastActivityAt: 2,
      };

      await plugin.onload();
      const listSpy = vi.spyOn(SessionStorage.prototype, 'scan').mockImplementation(async (options) => {
        options?.onBatch?.(deviceMetadataRecords(backgroundMetadata));
        markBatchPublished();
        await scanRelease;
        return {
          records: deviceMetadataRecords(backgroundMetadata),
          complete: true,
          invalidMetadataCount: 0,
        };
      });
      const invalidateSpy = vi.spyOn(
        ProviderSettingsCoordinator,
        'invalidateConversationSessions',
      ).mockImplementation((conversations) => [...conversations]);
      const saveMetadataSpy = vi.spyOn(getConversationPersistence(plugin), 'saveMetadata');

      const load = plugin['sessionMetadata']['loadRemaining']();
      await batchPublished;
      await chatHostOf(plugin).deleteConversation(backgroundMetadata.id);
      saveMetadataSpy.mockClear();
      finishScan();
      await load;
      const invalidationCallCount = invalidateSpy.mock.calls.length;
      const saveMetadataCallCount = saveMetadataSpy.mock.calls.length;
      listSpy.mockRestore();
      invalidateSpy.mockRestore();
      saveMetadataSpy.mockRestore();

      expect(invalidationCallCount).toBeGreaterThan(0);
      expect(saveMetadataCallCount).toBe(0);
      expect(chatHostOf(plugin).getCachedConversation(backgroundMetadata.id)).toBeNull();
    });

    it('suppresses metadata tombstoned after scanning but before source resolution', async () => {
      const tombstonedMetadata = {
        id: 'tombstoned-during-source-resolution',
        providerId: 'kiro' as const,
        title: 'Tombstoned during source resolution',
        createdAt: 1,
        lastActivityAt: 2,
      };

      await plugin.onload();
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockImplementation(async (options) => {
          options?.onBatch?.(deviceMetadataRecords(tombstonedMetadata));
          return {
            records: deviceMetadataRecords(tombstonedMetadata),
            complete: true,
            invalidMetadataCount: 0,
          };
        });
      const loadSpy = vi.spyOn(SessionStorage.prototype, 'load')
        .mockResolvedValue(null);

      await plugin['sessionMetadata']['loadRemaining']();

      expect(loadSpy).toHaveBeenCalledWith(tombstonedMetadata.id);
      expect(chatHostOf(plugin).getCachedConversation(tombstonedMetadata.id)).toBeNull();

      scanSpy.mockRestore();
      loadSpy.mockRestore();
    });

    it('suppresses an already cached shell tombstoned during source resolution', async () => {
      const tombstonedMetadata = {
        id: 'cached-shell-tombstoned-during-source-resolution',
        providerId: 'kiro' as const,
        title: 'Cached shell tombstoned during source resolution',
        createdAt: 1,
        lastActivityAt: 2,
      };

      await plugin.onload();
      const shell = plugin['sessionMetadata'].createShell(
        tombstonedMetadata,
      );
      repositoryOf(plugin).mergeMetadataConversations([shell]);
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan')
        .mockImplementation(async (options) => {
          options?.onBatch?.(deviceMetadataRecords(tombstonedMetadata));
          return {
            records: deviceMetadataRecords(tombstonedMetadata),
            complete: true,
            invalidMetadataCount: 0,
          };
        });
      const loadSpy = vi.spyOn(SessionStorage.prototype, 'load')
        .mockResolvedValue(null);

      await plugin['sessionMetadata']['loadRemaining']();

      expect(chatHostOf(plugin).getCachedConversation(tombstonedMetadata.id)).toBeNull();

      scanSpy.mockRestore();
      loadSpy.mockRestore();
    });

  });

  describe('onunload', () => {
    it('should complete without error', async () => {
      await plugin.onload();

      expect(() => plugin.onunload()).not.toThrow();
    });

    it('disposes the application execution lifecycle registry', async () => {
      await plugin.onload();
      const disposeSpy = vi.spyOn(
        plugin.executionLifecycleRegistry,
        'dispose',
      );

      plugin.onunload();
      await plugin['applicationShutdownPromise'];

      expect(disposeSpy).toHaveBeenCalledTimes(1);
    });

    it('drains views before disposing execution and workspace resources', async () => {
      await plugin.onload();
      let resolveViewDrain!: () => void;
      const viewDrain = new Promise<void>((resolve) => {
        resolveViewDrain = resolve;
      });
      const prepareForPluginUnload = vi.fn(() => viewDrain);
      mockApp.workspace.getLeavesOfType.mockImplementation((type: string) => type === VIEW_TYPE_CLAUDIAN ? [{
        view: {
          prepareForPluginUnload,
          getTabManager: vi.fn(),
        },
      }] : []);
      const disposeExecution = vi.spyOn(
        plugin.executionLifecycleRegistry,
        'dispose',
      ).mockResolvedValue(undefined);
      const disposeWorkspaces = vi.spyOn(
        ProviderWorkspaceRegistry,
        'disposeInitialized',
      ).mockResolvedValue(undefined);

      plugin.onunload();
      await Promise.resolve();

      expect(prepareForPluginUnload).toHaveBeenCalledTimes(1);
      expect(disposeExecution).not.toHaveBeenCalled();
      expect(disposeWorkspaces).not.toHaveBeenCalled();

      resolveViewDrain();
      await plugin['applicationShutdownPromise'];

      expect(disposeExecution).toHaveBeenCalledTimes(1);
      expect(disposeWorkspaces).toHaveBeenCalledTimes(1);
      expect(disposeExecution.mock.invocationCallOrder[0]).toBeLessThan(
        disposeWorkspaces.mock.invocationCallOrder[0],
      );
    });
  });

  describe('activateView', () => {
    it('should reveal existing leaf if view already exists', async () => {
      const focusActiveInput = vi.fn();
      const mockLeaf = {
        id: 'existing-leaf',
        view: {
          getTabManager: vi.fn(),
          focusActiveInput,
        },
      };
      mockApp.workspace.getLeavesOfType.mockReturnValue([mockLeaf]);

      await plugin.onload();
      await viewsOf(plugin).activateView();

      expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockLeaf);
      expect(focusActiveInput).toHaveBeenCalledTimes(1);
    });

    it('focuses a newly revealed right-sidebar chat even when the root editor stays most recent', async () => {
      const focusActiveInput = vi.fn();
      const mockRightLeaf = {
        setViewState: vi.fn().mockResolvedValue(undefined),
        view: {
          getTabManager: vi.fn(),
          focusActiveInput,
        },
      };
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getRightLeaf.mockReturnValue(mockRightLeaf);
      mockApp.workspace.getMostRecentLeaf.mockReturnValue({ id: 'previous-editor-leaf' });

      await plugin.onload();
      await viewsOf(plugin).activateView();

      expect(mockApp.workspace.getRightLeaf).toHaveBeenCalledWith(false);
      expect(mockRightLeaf.setViewState).toHaveBeenCalledWith({
        type: VIEW_TYPE_CLAUDIAN,
        active: true,
      });
      expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockRightLeaf);
      expect(focusActiveInput).toHaveBeenCalledTimes(1);
      expect(mockApp.workspace.revealLeaf.mock.invocationCallOrder[0]).toBeLessThan(
        focusActiveInput.mock.invocationCallOrder[0],
      );
    });

    it('does not reclaim focus when another leaf activates during cold view setup', async () => {
      let resolveViewSetup!: () => void;
      const focusActiveInput = vi.fn();
      const mockRightLeaf = {
        setViewState: vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
          resolveViewSetup = resolve;
        })),
        view: {
          getTabManager: vi.fn(),
          focusActiveInput,
        },
      };
      const activeLeafListeners = new Map<object, (leaf: unknown) => void>();
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getRightLeaf.mockReturnValue(mockRightLeaf);
      mockApp.workspace.on.mockImplementation((event: string, listener: (leaf: unknown) => void) => {
        const eventRef = { event, listener };
        if (event === 'active-leaf-change') {
          activeLeafListeners.set(eventRef, listener);
        }
        return eventRef;
      });
      mockApp.workspace.offref = vi.fn((eventRef: object) => {
        activeLeafListeners.delete(eventRef);
      });

      await plugin.onload();
      const activation = viewsOf(plugin).activateView();
      for (const listener of activeLeafListeners.values()) {
        listener({ id: 'newer-editor-leaf' });
      }
      resolveViewSetup();
      await activation;

      expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockRightLeaf);
      expect(focusActiveInput).not.toHaveBeenCalled();
      expect(activeLeafListeners.size).toBe(0);
    });

    it('should create new leaf in left sidebar when chatViewPlacement is left-sidebar', async () => {
      const mockLeftLeaf = {
        setViewState: vi.fn().mockResolvedValue(undefined),
      };
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getLeftLeaf.mockReturnValue(mockLeftLeaf);

      await plugin.onload();
      (plugin.settings as ClaudianSettings).chatViewPlacement = 'left-sidebar';
      await viewsOf(plugin).activateView();

      expect(mockApp.workspace.getLeftLeaf).toHaveBeenCalledWith(false);
      expect(mockApp.workspace.getRightLeaf).not.toHaveBeenCalled();
      expect(mockApp.workspace.getLeaf).not.toHaveBeenCalled();
      expect(mockLeftLeaf.setViewState).toHaveBeenCalledWith({
        type: VIEW_TYPE_CLAUDIAN,
        active: true,
      });
    });

    it('should handle null right leaf gracefully', async () => {
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getRightLeaf.mockReturnValue(null);

      await plugin.onload();

      // Should not throw
      await expect(viewsOf(plugin).activateView()).resolves.not.toThrow();
    });

    it('should create new leaf in main editor area when chatViewPlacement is main-tab', async () => {
      const mockMainLeaf = {
        setViewState: vi.fn().mockResolvedValue(undefined),
      };
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getLeaf.mockReturnValue(mockMainLeaf);

      await plugin.onload();
      (plugin.settings as ClaudianSettings).chatViewPlacement = 'main-tab';
      await viewsOf(plugin).activateView();

      expect(mockApp.workspace.getLeaf).toHaveBeenCalledWith('tab');
      expect(mockApp.workspace.getRightLeaf).not.toHaveBeenCalled();
      expect(mockApp.workspace.getLeftLeaf).not.toHaveBeenCalled();
      expect(mockMainLeaf.setViewState).toHaveBeenCalledWith({
        type: VIEW_TYPE_CLAUDIAN,
        active: true,
      });
    });

    it('should handle null main leaf gracefully when chatViewPlacement is main-tab', async () => {
      mockApp.workspace.getLeavesOfType.mockReturnValue([]);
      mockApp.workspace.getLeaf.mockReturnValue(null);

      await plugin.onload();
      (plugin.settings as ClaudianSettings).chatViewPlacement = 'main-tab';

      await expect(viewsOf(plugin).activateView()).resolves.not.toThrow();
    });
  });

  describe('loadSettings', () => {
    it('should merge saved data with defaults', async () => {
      // Mock claudian-settings.json exists with custom values (Claudian-specific settings)
      mockApp.vault.adapter.exists.mockImplementation(async (path: string) => {
        return path === '.obsidian/plugins/kirodian/kirodian-settings.json';
      });
      mockApp.vault.adapter.read.mockImplementation(async (path: string) => {
        if (path === '.obsidian/plugins/kirodian/kirodian-settings.json') {
          return JSON.stringify({
            userName: 'TestUser',
          });
        }
        return '';
      });

      await plugin.onload();

      expect(plugin.settings.userName).toBe('TestUser');
      expect(plugin.settings.hiddenCommands).toEqual(DEFAULT_SETTINGS.hiddenCommands);
    });

    it('should use defaults when no saved data', async () => {
      // No settings file exists
      mockApp.vault.adapter.exists.mockResolvedValue(false);
      (plugin.loadData as Mock).mockResolvedValue(null);

      await plugin.onload();

      // Compare persisted values; provider discovery may attach transient symbol metadata.
      // An empty store yields DEFAULT_SETTINGS verbatim (claude settingsProvider,
      // no per-provider seeding) rather than a provider-normalized shape.
      expect(JSON.parse(JSON.stringify(plugin.settings))).toEqual(expectedDefaultSettings());
    });

    it('should use defaults when loadData returns empty object', async () => {
      // No settings file exists
      mockApp.vault.adapter.exists.mockResolvedValue(false);
      (plugin.loadData as Mock).mockResolvedValue({});

      await plugin.onload();

      // Compare persisted values; provider discovery may attach transient symbol metadata.
      // An empty store yields DEFAULT_SETTINGS verbatim (claude settingsProvider,
      // no per-provider seeding) rather than a provider-normalized shape.
      expect(JSON.parse(JSON.stringify(plugin.settings))).toEqual(expectedDefaultSettings());
    });

    it('preserves the saved model while applying environment configuration', async () => {
      // Mock claudian-settings.json with environment variables
      mockApp.vault.adapter.exists.mockImplementation(async (path: string) => {
        return path === '.obsidian/plugins/kirodian/kirodian-settings.json';
      });
      mockApp.vault.adapter.read.mockImplementation(async (path: string) => {
        if (path === '.obsidian/plugins/kirodian/kirodian-settings.json') {
          return JSON.stringify({
            environmentVariables: 'KIRO_CUSTOM_ENV=changed',
            lastEnvHash: '',
          });
        }
        return '';
      });

      await plugin.onload();

      expect(plugin.settings.model).toBe(DEFAULT_SETTINGS.model);
      // Env-hash reconciliation during load persists the normalized settings via
      // ClaudianSettingsStorage.save, observable as a write to the settings file.
      expect(mockApp.vault.adapter.write).toHaveBeenCalledWith(
        '.obsidian/plugins/kirodian/kirodian-settings.json',
        expect.any(String),
      );
    });
  });

  describe('saveSettings', () => {
    it('should save settings to file', async () => {
      await plugin.onload();

      await chatHostOf(plugin).mutateSettings(() => undefined);

      // Claudian-specific settings should be written to .obsidian/plugins/kirodian/kirodian-settings.json
      expect(mockApp.vault.adapter.write).toHaveBeenCalledWith(
        '.obsidian/plugins/kirodian/kirodian-settings.json',
        expect.any(String)
      );

      // The written content should include state fields
      const writeCall = (mockApp.vault.adapter.write as Mock).mock.calls.find(
        ([path]) => path === '.obsidian/plugins/kirodian/kirodian-settings.json'
      );
      expect(writeCall).toBeDefined();
      const content = JSON.parse(writeCall![1]);
      expect(content).not.toHaveProperty('activeConversationId');
      expect(content).toHaveProperty('providerConfigs.kiro.environmentHash');
      expect(content).not.toHaveProperty('enableBlocklist');
      expect(content).not.toHaveProperty('blockedCommands');
      // Permissions are now in .claude/settings.json (CC format), not claudian-settings.json
      expect(content).not.toHaveProperty('permissions');
    });
  });

  describe('notifyProviderChatOptionsChanged', () => {
    it('reconciles durable conversation models before refreshing views', async () => {
      await plugin.onload();
      const events: string[] = [];
      const repository = repositoryOf(plugin);
      vi.spyOn(repository, 'reconcileSelectedModels').mockImplementation(async () => {
        events.push('reconcile');
        return [];
      });
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        refreshModelSelector: vi.fn(() => events.push('refresh')),
      })]);

      chatHostOf(plugin).notifyProviderChatOptionsChanged('kiro');
      await plugin['providerChatOptions']['tail'];

      expect(events).toEqual(['reconcile', 'refresh']);
    });

    it('does not refresh model selectors when durable reconciliation fails', async () => {
      await plugin.onload();
      const repository = repositoryOf(plugin);
      vi.spyOn(repository, 'reconcileSelectedModels')
        .mockRejectedValue(new Error('disk full'));
      const refreshModelSelector = vi.fn();
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        refreshModelSelector,
      })]);

      chatHostOf(plugin).notifyProviderChatOptionsChanged('kiro');
      await plugin['providerChatOptions']['tail'];

      expect(refreshModelSelector).not.toHaveBeenCalled();
    });
  });

  describe('applyEnvironmentVariables', () => {
    it('holds the execution lifecycle transition across the environment settings commit', async () => {
      await plugin.onload();
      const events: string[] = [];
      const unregister = plugin.executionLifecycleRegistry.registerTransitionHook('kiro', {
        beforeTransition: () => {
          events.push('before');
        },
        afterTransition: () => {
          events.push('after');
        },
      });
      mockApp.vault.adapter.write.mockImplementation(async () => {
        events.push('write');
      });

      await plugin.providerHost.applyEnvironmentVariables('provider:kiro', 'KIRO_PROFILE=new');

      expect(events).toEqual(['before', 'write', 'after']);
      expect(plugin.providerHost.getEnvironmentVariablesForScope('provider:kiro')).toBe('KIRO_PROFILE=new');
      unregister();
    });

    it('reconciles affected conversation models before refreshing after environment changes', async () => {
      await plugin.onload();
      const events: string[] = [];
      const repository = repositoryOf(plugin);
      vi.spyOn(repository, 'reconcileSelectedModels').mockImplementation(async () => {
        events.push('reconcile');
        return [];
      });
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        invalidateProviderCommandCaches: vi.fn(() => events.push('invalidate')),
        refreshModelSelector: vi.fn(() => events.push('refresh')),
      })]);

      await plugin.providerHost.applyEnvironmentVariables(
        'provider:kiro',
        'KIRO_CUSTOM_ENV=enterprise',
      );

      expect(events).toEqual(['invalidate', 'reconcile', 'refresh']);
      expect(repository.reconcileSelectedModels).toHaveBeenCalledWith('kiro');
    });

    it('lets an initialized transition owner resolve CLI without reinitializing services', async () => {
      await plugin.onload();
      const cliResolver = {
        reset: vi.fn(),
        resolveFromSettings: vi.fn().mockReturnValue('/owned/claude'),
      };
      ProviderWorkspaceRegistry.setServices('kiro', { cliResolver });

      await expect(plugin.providerHost.getResolvedProviderCliPath('kiro', {
        providerTransitionOwner: true,
      })).resolves.toBe('/owned/claude');
      expect(cliResolver.resolveFromSettings).toHaveBeenCalledWith(
        plugin.settings,
        { providerTransitionOwner: true },
      );
    }, 15000);

    it('does not initialize a cold provider for transition-owner CLI resolution', async () => {
      await plugin.onload();
      ProviderWorkspaceRegistry.setServices('kiro', undefined);
      const initialize = vi.fn(async () => ({
        cliResolver: {
          reset: vi.fn(),
          resolveFromSettings: vi.fn().mockReturnValue('/cold/claude'),
        },
      }));
      ProviderWorkspaceRegistry.register('kiro', { initialize });

      await expect(plugin.providerHost.getResolvedProviderCliPath('kiro', {
        providerTransitionOwner: true,
      })).rejects.toThrow('requires initialized workspace services');
      expect(initialize).not.toHaveBeenCalled();
    }, 15000);

    // The transition-owner cases above mutate the global ProviderWorkspaceRegistry
    // for 'kiro' (setServices/register) without restoring it. Left polluted, a
    // later plugin.onload() in the same worker can hang on a broken kiro workspace
    // under CI test sharding. Rebuild the built-in registration after each case.
    afterEach(() => {
      ProviderWorkspaceRegistry.clear();
      registerBuiltInProviders();
    });

    it('recovers the committed environment before surfacing a post-commit publication failure', async () => {
      await plugin.onload();
      const publicationError = new Error('post-commit publication failed');
      const invalidateSpy = vi.spyOn(
        repositoryOf(plugin),
        'invalidateProviderSessions',
      ).mockImplementationOnce(() => {
        throw publicationError;
      });
      const markStale = vi.fn();
      const unregister = plugin.executionLifecycleRegistry.registerTransitionHook('kiro', {
        beforeTransition: () => markStale(),
      });
      ProviderWorkspaceRegistry.setServices('kiro', {
        modelCatalog: partialMock<ProviderWorkspaceServices['modelCatalog']>({ markStale }),
      });
      const invalidateProviderCommandCaches = vi.fn();
      const refreshModelSelector = vi.fn();
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        invalidateProviderCommandCaches,
        refreshModelSelector,
      })]);
      const initialGeneration = plugin.executionLifecycleRegistry
        .getProviderGeneration('kiro');

      try {
        const firstError = await plugin.providerHost.applyEnvironmentVariables(
          'provider:kiro',
          'KIRO_PROFILE=committed',
        ).catch(error => error);

        expect(plugin.providerHost.getEnvironmentVariablesForScope('provider:kiro'))
          .toBe('KIRO_PROFILE=committed');
        expect(markStale).toHaveBeenCalledTimes(1);
        expect(markStale).toHaveBeenCalledWith();
        expect(invalidateProviderCommandCaches).toHaveBeenCalledWith(['kiro']);
        expect(refreshModelSelector).toHaveBeenCalledTimes(1);
        expect(plugin.executionLifecycleRegistry.getProviderGeneration('kiro'))
          .toBe(initialGeneration + 1);
        expect(invalidateSpy).toHaveBeenCalledTimes(1);
        expect(firstError).toBe(publicationError);

        await plugin.providerHost.applyEnvironmentVariables('provider:kiro', 'KIRO_PROFILE=next');

        expect(plugin.providerHost.getEnvironmentVariablesForScope('provider:kiro')).toBe('KIRO_PROFILE=next');
        expect(markStale).toHaveBeenCalledTimes(2);
        expect(plugin.executionLifecycleRegistry.getProviderGeneration('kiro'))
          .toBe(initialGeneration + 2);
        expect(invalidateSpy).toHaveBeenCalledTimes(2);
      } finally {
        unregister();
        invalidateSpy.mockRestore();
      }
    });

    it('updates runtime env vars when changed', async () => {
      await plugin.onload();

      await plugin.providerHost.applyEnvironmentVariables('shared', 'A=2');
      expect(plugin.providerHost.getEnvironmentVariablesForScope('shared')).toBe('A=2');

      await plugin.providerHost.applyEnvironmentVariables('shared', 'A=3');
      expect(plugin.providerHost.getEnvironmentVariablesForScope('shared')).toBe('A=3');

      // No change - should not update
      const currentEnv = plugin.providerHost.getEnvironmentVariablesForScope('shared');
      await plugin.providerHost.applyEnvironmentVariables('shared', 'A=3');
      expect(plugin.providerHost.getEnvironmentVariablesForScope('shared')).toBe(currentEnv);
    });

    it('invalidates provider executions through the lifecycle registry when env changes', async () => {
      await plugin.onload();
      const initialGeneration = plugin.executionLifecycleRegistry
        .getProviderGeneration('kiro');

      const mockView = {
        getTabManager: vi.fn(),
        invalidateProviderCommandCaches: vi.fn(),
        refreshModelSelector: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(mockView)]);

      // Change env but not in a way that affects model
      await plugin.providerHost.applyEnvironmentVariables('shared', 'SOME_VAR=value');

      expect(plugin.executionLifecycleRegistry.getProviderGeneration('kiro'))
        .toBe(initialGeneration + 1);
      expect(mockView.getTabManager).not.toHaveBeenCalled();
    });

    it('does not inspect open tab execution state during provider transitions', async () => {
      await plugin.onload();

      const createView = () => {
        const getTabManager = vi.fn();
        return {
          getTabManager,
          view: {
            getTabManager,
            invalidateProviderCommandCaches: vi.fn(),
            refreshModelSelector: vi.fn(),
          },
        };
      };
      const first = createView();
      const second = createView();
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([
        partialMock<ChatView>(first.view),
        partialMock<ChatView>(second.view),
      ]);

      await plugin.providerHost.applyEnvironmentVariables('shared', 'SOME_VAR=value');

      expect(first.getTabManager).not.toHaveBeenCalled();
      expect(second.getTabManager).not.toHaveBeenCalled();
    });

    it('does not touch an initialized blank Kiro tab during an environment transition', async () => {
      await plugin.onload();
      const initialGeneration = plugin.executionLifecycleRegistry
        .getProviderGeneration('kiro');

      const mockView = {
        getTabManager: vi.fn(),
        invalidateProviderCommandCaches: vi.fn(),
        refreshModelSelector: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(mockView)]);

      await plugin.providerHost.applyEnvironmentVariables(
        'provider:kiro',
        'KIRO_PROFILE=first-turn-reload',
      );

      expect(plugin.executionLifecycleRegistry.getProviderGeneration('kiro'))
        .toBe(initialGeneration + 1);
      expect(mockView.getTabManager).not.toHaveBeenCalled();
    });

    it('does not coordinate environment changes through open Kiro tabs', async () => {
      await plugin.onload();
      const conversation = await chatHostOf(plugin).createConversation({ providerId: 'kiro' });
      const initialGeneration = plugin.executionLifecycleRegistry
        .getProviderGeneration('kiro');
      const mockView = {
        getTabManager: vi.fn(),
        invalidateProviderCommandCaches: vi.fn(),
        refreshModelSelector: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(mockView)]);

      await plugin.providerHost.applyEnvironmentVariables(
        'provider:kiro',
        'KIRO_PROFILE=streaming-first-turn',
      );

      expect(plugin.executionLifecycleRegistry.getProviderGeneration('kiro'))
        .toBe(initialGeneration + 1);
      expect(mockView.getTabManager).not.toHaveBeenCalled();
      expect(chatHostOf(plugin).getConversationSync(conversation.id)?.sessionId).toBeNull();
    });
  });

  describe('applyProviderRuntimeSettings', () => {
    it('advances the Kiro fingerprint while preserving reload-policy sessions', async () => {
      await plugin.onload();
      const conversation = await chatHostOf(plugin).createConversation({
        providerId: 'kiro',
        sessionId: 'kiro-session-id',
      });
      await chatHostOf(plugin).updateConversation(conversation.id, {
        providerState: { sessionDirectory: '/tmp/kiro/session-id' },
      });
      const hostnameKey = getHostnameKey();

      await plugin.providerHost.applyProviderRuntimeSettings(['kiro'], (settings) => {
        updateKiroProviderSettings(settings, {
          cliPathsByHost: { [hostnameKey]: '/custom/kiro' },
          enabled: true,
        });
      });

      const kiroSettings = getKiroProviderSettings(plugin.settings);
      expect(kiroSettings.environmentHash).toBe(computeKiroEnvironmentHash(plugin.settings));
      expect(chatHostOf(plugin).getConversationSync(conversation.id)).toEqual(expect.objectContaining({
        sessionId: 'kiro-session-id',
        providerState: { sessionDirectory: '/tmp/kiro/session-id' },
      }));
      expect(ProviderSettingsCoordinator.reconcileProviders(
        plugin.settings,
        ['kiro'],
      ).changed).toBe(false);
    });

  });

  describe('ribbon icon callback', () => {
    it('reveals existing view when ribbon icon is clicked', async () => {
      await plugin.onload();
      const mockLeaf = { id: 'existing' };
      mockApp.workspace.getLeavesOfType.mockReturnValue([mockLeaf]);

      expect(plugin.addRibbonIcon).toHaveBeenCalledWith(
        'bot',
        'Open Kirodian',
        expect.any(Function),
      );
      const ribbonCallback = (plugin.addRibbonIcon as Mock).mock.calls[0][2];
      await ribbonCallback();

      expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockLeaf);
    });
  });

  describe('command callback', () => {
    it('reveals existing view when command is executed', async () => {
      await plugin.onload();
      const mockLeaf = { id: 'existing' };
      mockApp.workspace.getLeavesOfType.mockReturnValue([mockLeaf]);

      expect(plugin.addCommand).toHaveBeenCalledWith({
        id: 'open-view',
        name: 'Toggle chat view',
        callback: expect.any(Function),
      });
      const commandConfig = getRegisteredCommand('open-view');
      await commandConfig.callback();

      expect(mockApp.workspace.revealLeaf).toHaveBeenCalledWith(mockLeaf);
    });
  });

  it.each([
    ['focus-zen-mode-input', 'Toggle chat input focus'],
    ['toggle-zen-mode-history', 'Toggle zen mode history'],
  ])('registers %s for hotkey assignment', async (id, name) => {
    await plugin.onload();
    const command = getRegisteredCommand(id);
    expect(command.name).toBe(name);
    expect(command.checkCallback(true)).toBe(false);
  });

  describe('new-tab command', () => {
    it('routes current-tab commands to the focused view when several leaves exist', async () => {
      await plugin.onload();
      const makeView = (id: string) => {
        const manager = {
          getActiveTab: () => ({ state: { isStreaming: false } }),
          getActiveTabId: () => id,
          closeTab: vi.fn().mockResolvedValue(undefined),
          createNewConversation: vi.fn().mockResolvedValue(undefined),
        };
        return {
          getTabManager: () => manager,
          getCompactTabManager: () => manager,
          prepareForPluginUnload: async () => undefined,
          manager,
        };
      };
      const first = { view: makeView('first-tab') };
      const focused = { view: makeView('focused-tab') };
      mockApp.workspace.getLeavesOfType.mockReturnValue([first, focused]);
      mockApp.workspace.getActiveViewOfType.mockReturnValue(focused.view);
      expect(getRegisteredCommand('close-current-tab').checkCallback(false)).toBe(true);
      expect(getRegisteredCommand('new-session').checkCallback(false)).toBe(true);
      expect(focused.view.manager.closeTab).toHaveBeenCalledWith('focused-tab');
      expect(focused.view.manager.createNewConversation).toHaveBeenCalledTimes(1);
      expect(first.view.manager.closeTab).not.toHaveBeenCalled();
      expect(first.view.manager.createNewConversation).not.toHaveBeenCalled();
      mockApp.workspace.getActiveViewOfType.mockReturnValue(null);
      expect(chatHostOf(plugin).getView()).toBe(first.view);
    });

    it('delegates New to the focused view layout', async () => {
      await plugin.onload();

      const startNewConversation = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(viewsOf(plugin), 'getView').mockReturnValue(partialMock<ChatView>({
        getTabManager: vi.fn().mockReturnValue({}),
        startNewConversation,
      }));

      const command = getRegisteredCommand('new-tab');
      expect(command.name).toBe('New');
      expect(command.checkCallback(false)).toBe(true);
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(startNewConversation).toHaveBeenCalledTimes(1);
    });

    it('keeps replace and close tab commands out of dual mode', async () => {
      await plugin.onload();

      vi.spyOn(viewsOf(plugin), 'getView').mockReturnValue(partialMock<ChatView>({
        getCompactTabManager: () => null,
        getTabManager: vi.fn().mockReturnValue({
          getActiveTab: vi.fn().mockReturnValue({ state: { isStreaming: false } }),
        }),
      }));

      const replaceCommand = getRegisteredCommand('new-session');
      const closeCommand = getRegisteredCommand('close-current-tab');
      expect(replaceCommand.name).toBe('Replace current conversation');
      expect(replaceCommand.checkCallback(true)).toBe(false);
      expect(closeCommand.checkCallback(true)).toBe(false);
    });

    it('opens the view without creating a duplicate tab when no tab layout is persisted', async () => {
      await plugin.onload();

      const createNewTab = vi.fn().mockResolvedValue(undefined);
      const focusActiveInput = vi.fn();
      const mockView = {
        createNewTab,
        focusActiveInput,
      };

      let viewOpened = false;
      vi.spyOn(viewsOf(plugin), 'activateView').mockImplementation(async () => {
        viewOpened = true;
      });
      vi.spyOn(viewsOf(plugin), 'getView').mockImplementation(() => (
        viewOpened ? partialMock<ChatView>(mockView) : null
      ));

      const command = getRegisteredCommand('new-tab');

      expect(command.checkCallback(true)).toBe(true);
      expect(command.checkCallback(false)).toBe(true);

      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(viewsOf(plugin).activateView).toHaveBeenCalledTimes(1);
      expect(createNewTab).not.toHaveBeenCalled();
      expect(focusActiveInput).toHaveBeenCalledTimes(1);
    });

    it('starts from the fresh runtime tab after reopening a persisted layout', async () => {
      (plugin.loadData as Mock).mockResolvedValue({
        tabManagerState: {
          openTabs: [
            { tabId: 'tab-1', conversationId: null },
          ],
          activeTabId: 'tab-1',
        },
      });

      await plugin.onload();

      const createNewTab = vi.fn().mockResolvedValue(undefined);
      const focusActiveInput = vi.fn();
      const mockView = {
        createNewTab,
        focusActiveInput,
      };

      let viewOpened = false;
      vi.spyOn(viewsOf(plugin), 'activateView').mockImplementation(async () => {
        viewOpened = true;
      });
      vi.spyOn(viewsOf(plugin), 'getView').mockImplementation(() => (
        viewOpened ? partialMock<ChatView>(mockView) : null
      ));

      const command = getRegisteredCommand('new-tab');

      expect(command.checkCallback(true)).toBe(true);
      expect(command.checkCallback(false)).toBe(true);

      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(viewsOf(plugin).activateView).toHaveBeenCalledTimes(1);
      expect(createNewTab).not.toHaveBeenCalled();
      expect(focusActiveInput).toHaveBeenCalledTimes(1);
    });

    it('stays available regardless of the former tab limit', async () => {
      await plugin.onload();

      const mockView = {
        getTabManager: vi.fn().mockReturnValue({
          canCreateTab: vi.fn().mockReturnValue(false),
        }),
      };

      vi.spyOn(viewsOf(plugin), 'getView').mockReturnValue(partialMock<ChatView>(mockView));

      const command = getRegisteredCommand('new-tab');

      expect(command.checkCallback(true)).toBe(true);
    });

    it('keeps tab commands unavailable while a Claudian leaf view is not initialized', async () => {
      await plugin.onload();

      mockApp.workspace.getLeavesOfType.mockReturnValue([{ view: {} }]);

      for (const commandId of ['new-tab', 'new-session', 'close-current-tab']) {
        const command = getRegisteredCommand(commandId);

        expect(() => command.checkCallback(true)).not.toThrow();
        expect(command.checkCallback(true)).toBe(false);
      }
    });

    it('ignores the persisted runtime layout when checking new-tab availability', async () => {
      (plugin.loadData as Mock).mockResolvedValue({
        tabManagerState: {
          openTabs: [
            { tabId: 'tab-1', conversationId: null },
            { tabId: 'tab-2', conversationId: null },
            { tabId: 'tab-3', conversationId: null },
          ],
          activeTabId: 'tab-3',
        },
      });

      await plugin.onload();

      vi.spyOn(viewsOf(plugin), 'getView').mockReturnValue(null);

      const command = getRegisteredCommand('new-tab');

      expect(command.checkCallback(true)).toBe(true);
    });
  });

  describe('createConversation', () => {
    it('creates a retrievable blank conversation with a default title', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();

      expect(conv.id).toMatch(/^conv-\d+-[a-z0-9]+$/);
      expect(conv.messages).toEqual([]);
      expect(conv.sessionId).toBeNull();
      expect(conv.title).toBeTruthy();
      expect(conv.title.length).toBeGreaterThan(0);
      const fetched = await chatHostOf(plugin).getConversationById(conv.id);
      expect(fetched?.id).toBe(conv.id);
    });

    it('should store the selected model in conversation metadata', async () => {
      await plugin.onload();
      seedKiroModel(plugin, 'sonnet');

      const conv = await chatHostOf(plugin).createConversation({ providerId: 'kiro', selectedModel: 'kiro/sonnet' });
      const fetched = await chatHostOf(plugin).getConversationById(conv.id);

      expect(conv.selectedModel).toBe('kiro/sonnet');
      expect(fetched?.selectedModel).toBe('kiro/sonnet');
    });

    it('should lazily migrate missing selected model from usage metadata', async () => {
      await plugin.onload();
      seedKiroModel(plugin, 'opus');

      const conv = await chatHostOf(plugin).createConversation({ providerId: 'kiro' });
      delete (conv as { selectedModel?: string }).selectedModel;
      conv.usage = {
        model: 'kiro/opus',
        inputTokens: 1,
        contextTokens: 1,
        contextWindow: 200000,
        percentage: 1,
      };
      repositoryOf(plugin).replaceAll([conv]);
      const saveMetadataSpy = vi.spyOn(getConversationPersistence(plugin), 'saveMetadata');
      saveMetadataSpy.mockClear();

      const fetched = await chatHostOf(plugin).getConversationById(conv.id);

      expect(fetched?.selectedModel).toBe('kiro/opus');
      expect(saveMetadataSpy).toHaveBeenCalledWith(expect.objectContaining({
        selectedModel: 'kiro/opus',
      }));
    });

    it('should not permanently default legacy conversations with unknown model metadata', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      delete (conv as { selectedModel?: string }).selectedModel;
      repositoryOf(plugin).replaceAll([conv]);
      const saveMetadataSpy = vi.spyOn(getConversationPersistence(plugin), 'saveMetadata');
      saveMetadataSpy.mockClear();

      const fetched = await chatHostOf(plugin).getConversationById(conv.id);

      expect(fetched?.selectedModel).toBeUndefined();
      expect(saveMetadataSpy).not.toHaveBeenCalled();
    });

    // Note: Session management is now per-tab via TabManager
  });

  describe('switchConversation', () => {
    it('should switch to existing conversation', async () => {
      await plugin.onload();

      const conv1 = await chatHostOf(plugin).createConversation();
      await chatHostOf(plugin).createConversation(); // Create second conversation to switch from

      const result = await chatHostOf(plugin).switchConversation(conv1.id);

      expect(result?.id).toBe(conv1.id);
    });

    // Note: Session ID restoration is now handled per-tab via TabManager

    it('should return null for non-existent conversation', async () => {
      await plugin.onload();

      const result = await chatHostOf(plugin).switchConversation('non-existent-id');

      expect(result).toBeNull();
    });
  });

  describe('deleteConversation', () => {
    it('should delete conversation by ID', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      const convId = conv.id;

      // Create another so we have at least one left
      await chatHostOf(plugin).createConversation();

      await chatHostOf(plugin).deleteConversation(convId);

      const list = chatHostOf(plugin).getConversationList();
      expect(list.find(c => c.id === convId)).toBeUndefined();
    });

    it('should allow deleting last conversation without recreating', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      await chatHostOf(plugin).deleteConversation(conv.id);

      const list = chatHostOf(plugin).getConversationList();
      expect(list).toEqual([]);
    });

    it('does not expose or invoke provider-native session deletion', async () => {
      await plugin.onload();
      const conv = await chatHostOf(plugin).createConversation({ sessionId: 'provider-session-1' });

      await chatHostOf(plugin).deleteConversation(conv.id);

      expect(chatHostOf(plugin).getConversationList().find(item => item.id === conv.id)).toBeUndefined();
    });

    it('resets each view through its tab owner when deleting a conversation', async () => {
      await plugin.onload();
      const conv = await chatHostOf(plugin).createConversation();
      const resetConversationTabs = vi.fn().mockResolvedValue(undefined);
      mockApp.workspace.getLeavesOfType.mockReturnValue([{
        view: { notifyConversationListChanged: vi.fn(), getTabManager: () => ({ resetConversationTabs }) },
      }]);
      await chatHostOf(plugin).deleteConversation(conv.id);
      expect(resetConversationTabs).toHaveBeenCalledWith(conv.id);
    });

    it('attempts every view and retries failed deletion associations', async () => {
      await plugin.onload();
      const conv = await chatHostOf(plugin).createConversation();
      const first = vi.fn().mockRejectedValueOnce(new Error('first tab failed')).mockResolvedValue(undefined);
      const second = vi.fn().mockResolvedValue(undefined);
      mockApp.workspace.getLeavesOfType.mockReturnValue([first, second].map(resetConversationTabs => ({
        view: { notifyConversationListChanged: vi.fn(), getTabManager: () => ({ resetConversationTabs }) },
      })));
      await expect(chatHostOf(plugin).deleteConversation(conv.id)).rejects.toThrow('first tab failed');
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
      expect(chatHostOf(plugin).getConversationList().find(item => item.id === conv.id)).toBeUndefined();
      await expect(chatHostOf(plugin).deleteConversation(conv.id)).resolves.toBeUndefined();
      expect(first).toHaveBeenCalledTimes(2);
      expect(second).toHaveBeenCalledTimes(2);
    });
  });

  describe('handleMissingProviderSession', () => {
    it('preserves the record when the provider cannot verify a safe disposition', async () => {
      await plugin.onload();
      const conv = await chatHostOf(plugin).createConversation({
        providerId: 'kiro',
        sessionId: 'unverified-provider-session',
      });

      await expect(chatHostOf(plugin).handleMissingProviderSession(
        conv.id,
        'different-reported-session',
      )).resolves.toBe('preserved');
      expect(chatHostOf(plugin).getConversationSync(conv.id)).toEqual(conv);
    });

  });

  describe('renameConversation', () => {
    it('should rename conversation', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();

      await chatHostOf(plugin).renameConversation(conv.id, 'New Title');

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.title).toBe('New Title');
    });

    it('should use default title if empty string provided', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();

      await chatHostOf(plugin).renameConversation(conv.id, 'Before whitespace rename');
      await chatHostOf(plugin).renameConversation(conv.id, '   ');

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.title.trim()).toBeTruthy();
      expect(updated?.title).toBe(updated?.title.trim());
      expect(updated?.title).not.toBe('Before whitespace rename');
    });

    it('notifies every open view after conversation list mutations', async () => {
      await plugin.onload();
      const firstView = {
        getTabManager: vi.fn().mockReturnValue(null),
        notifyConversationListChanged: vi.fn(),
      };
      const secondView = {
        getTabManager: vi.fn().mockReturnValue(null),
        notifyConversationListChanged: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([
        partialMock<ChatView>(firstView),
        partialMock<ChatView>(secondView),
      ]);

      const conversation = await chatHostOf(plugin).createConversation();
      const other = await chatHostOf(plugin).createConversation();
      await chatHostOf(plugin).renameConversation(conversation.id, 'Renamed');
      // Batch mutations refresh once regardless of how many sessions they change.
      const batch = [conversation.id, other.id];
      await chatHostOf(plugin).conversationLifecycle.setPinned(batch, true);
      await expect(chatHostOf(plugin).conversationLifecycle.archiveIf(batch, () => true)).resolves.toBe(2);
      await chatHostOf(plugin).conversationLifecycle.restore(batch);
      await chatHostOf(plugin).deleteConversation(conversation.id);

      expect(chatHostOf(plugin).getConversationList().find(({ id }) => id === other.id)).toMatchObject({ isArchived: false });
      expect(firstView.notifyConversationListChanged).toHaveBeenCalledTimes(7);
      expect(secondView.notifyConversationListChanged).toHaveBeenCalledTimes(7);
    });

    it('keeps a committed Conversation when an open view projection fails', async () => {
      await plugin.onload();
      const healthyView = {
        getTabManager: vi.fn().mockReturnValue(null),
        notifyConversationListChanged: vi.fn(),
      };
      const failingView = {
        getTabManager: vi.fn().mockReturnValue(null),
        notifyConversationListChanged: vi.fn(() => {
          throw new Error('detached view');
        }),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([
        partialMock<ChatView>(failingView),
        partialMock<ChatView>(healthyView),
      ]);

      const conversation = await chatHostOf(plugin).createConversation({
        linkedContentPath: 'Projects/Plan.md',
      });

      expect(chatHostOf(plugin).getConversationSync(conversation.id)).toEqual(conversation);
      expect(healthyView.notifyConversationListChanged).toHaveBeenCalledTimes(1);
    });
  });

  describe('setConversationArchived', () => {
    // The native-session-archive mirror (NativeSessionArchiveSync) only runs for a
    // provider that declares `providesSessionArchive`. Upstream declared it solely
    // on codex, which Kirodian removed in #52/#71, so no shipping provider (kiro,
    // claude) owns a native archive. The mirror-path contracts are covered by the
    // focused NativeSessionArchiveSync unit test; here we only assert that an
    // archive with no native-archive provider stays local and initializes nothing.
    it('does not initialize providers without native session archive', async () => {
      await plugin.onload();
      const ensureInitialized = vi.spyOn(ProviderWorkspaceRegistry, 'ensureInitialized');
      const conversation = await chatHostOf(plugin).createConversation({ providerId: 'kiro', sessionId: 'session-1' });
      ensureInitialized.mockClear();

      await chatHostOf(plugin).conversationLifecycle.setArchived(conversation.id, true);

      expect(chatHostOf(plugin).getConversationSync(conversation.id)?.isArchived).toBe(true);
      expect(ensureInitialized).not.toHaveBeenCalled();
    });
  });

  describe('Linked content path events', () => {
    async function detachedLinkedContentSession() {
      mockApp.vault.getAbstractFileByPath = vi.fn().mockReturnValue(null);
      const host = chatHostOf();
      const conversation = await host.createConversation({ linkedContentPath: 'Projects/Old/Plan.md' });
      const { attachment } = host.sessionRuntimes.acquire({ conversationId: conversation.id, providerId: conversation.providerId, draftModel: null }, { reveal: () => undefined });
      const model = attachment.runtime.model;
      await model.hydrate();
      void attachment.runtime.turns.run(signal => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve())));
      host.sessionRuntimes.release(attachment);
      const linked = model.linkedContentController;
      vi.spyOn(linked, 'handleCreated');
      vi.spyOn(linked, 'handleDeleted');
      vi.spyOn(linked, 'handleRenamed');
      return linked;
    }

    it('coalesces vault refreshes while delivering every path event immediately', async () => {
      await plugin.onload();
      const linked = await detachedLinkedContentSession();
      const second = await detachedLinkedContentSession();
      const view = { notifyConversationListChanged: vi.fn() };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(view)]);
      const listener = mockApp.vault.on.mock.calls.find((call: unknown[]) => call[0] === 'create')![1];
      for (let index = 0; index < 20; index++) listener(new MockTFile(`note-${index}.md`));
      expect(linked.handleCreated).toHaveBeenCalledTimes(20);
      expect(second.handleCreated).toHaveBeenCalledTimes(20);
      expect(view.notifyConversationListChanged).not.toHaveBeenCalled();
      await new Promise(resolve => window.setTimeout(resolve, 75));
      expect(view.notifyConversationListChanged).toHaveBeenCalledTimes(1);
    });

    it('registers Vault create, rename, and delete listeners', async () => {
      await plugin.onload();

      expect(mockApp.vault.on).toHaveBeenCalledWith('create', expect.any(Function));
      expect(mockApp.vault.on).toHaveBeenCalledWith('rename', expect.any(Function));
      expect(mockApp.vault.on).toHaveBeenCalledWith('delete', expect.any(Function));
    });

    it('rewrites linked file and folder paths without changing activity timestamps', async () => {
      await plugin.onload();
      const fileConversation = await chatHostOf(plugin).createConversation({
        linkedContentPath: 'Notes/Old.md',
      });
      const folderConversation = await chatHostOf(plugin).createConversation({
        linkedContentPath: 'Projects/Old/Plan.md',
      });
      const fileUpdatedAt = fileConversation.lastActivityAt;
      const folderUpdatedAt = folderConversation.lastActivityAt;
      await chatHostOf(plugin).setLinkedContentPinned('Notes/Old.md', true);
      await chatHostOf(plugin).setLinkedContentPinned('Projects/Old/Plan.md', true);

      await plugin['vaultContentEvents'].handleRename(
        new MockTFile('Notes/New.md'),
        'Notes/Old.md',
      );
      await plugin['vaultContentEvents'].handleRename(
        new MockTFolder('Projects/New'),
        'Projects/Old',
      );

      expect(chatHostOf(plugin).getConversationSync(fileConversation.id)).toMatchObject({
        linkedContentPath: 'Notes/New.md',
        lastActivityAt: fileUpdatedAt,
      });
      expect(chatHostOf(plugin).getConversationSync(folderConversation.id)).toMatchObject({
        linkedContentPath: 'Projects/New/Plan.md',
        lastActivityAt: folderUpdatedAt,
      });
      expect(plugin.settings.pinnedLinkedContentPaths).toEqual([
        'Notes/New.md',
        'Projects/New/Plan.md',
      ]);
    });

    it('removes deleted file and folder paths from pinned Linked content', async () => {
      await plugin.onload();
      await chatHostOf(plugin).setLinkedContentPinned('Notes/Plan.md', true);
      await chatHostOf(plugin).setLinkedContentPinned('Projects/Archive/One.md', true);
      await chatHostOf(plugin).setLinkedContentPinned('Projects/Archive/Two.md', true);

      await plugin['vaultContentEvents'].handleDelete(
        new MockTFile('Notes/Plan.md'),
      );
      await plugin['vaultContentEvents'].handleDelete(
        new MockTFolder('Projects/Archive'),
      );

      expect(plugin.settings.pinnedLinkedContentPaths).toEqual([]);
    });

    it('invalidates open history projections when unpinned targets disappear or reappear', async () => {
      await plugin.onload();
      const linked = await detachedLinkedContentSession();
      const view = {
        notifyConversationListChanged: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(view)]);

      await plugin['vaultContentEvents'].handleDelete(
        new MockTFile('Notes/Unpinned.md'),
      );

      expect(linked.handleDeleted).toHaveBeenCalledWith(
        'Notes/Unpinned.md',
        false,
      );
      await new Promise(resolve => window.setTimeout(resolve, 75));
      expect(view.notifyConversationListChanged).toHaveBeenCalledTimes(1);

      const createListener = mockApp.vault.on.mock.calls.find(
        (call: unknown[]) => call[0] === 'create',
      )?.[1];
      expect(createListener).toEqual(expect.any(Function));
      createListener(new MockTFile('Notes/Unpinned.md'));

      expect(linked.handleCreated).toHaveBeenCalledWith('Notes/Unpinned.md');
      await new Promise(resolve => window.setTimeout(resolve, 75));
      expect(view.notifyConversationListChanged).toHaveBeenCalledTimes(2);
    });

    it('refreshes a committed rename even when pinned-settings cleanup fails', async () => {
      await plugin.onload();
      const conversation = await chatHostOf(plugin).createConversation({ linkedContentPath: 'Notes/Old.md' });
      const view = { handleLinkedContentRenamed: vi.fn(), notifyConversationListChanged: vi.fn() };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(view)]);
      vi.spyOn(PinnedLinkedContentPathCoordinator.prototype, 'rewritePaths')
        .mockRejectedValueOnce(new Error('settings unavailable'));
      await expect(plugin['vaultContentEvents'].handleRename(new MockTFile('Notes/New.md'), 'Notes/Old.md'))
        .rejects.toThrow('settings unavailable');
      expect(chatHostOf(plugin).getConversationSync(conversation.id)?.linkedContentPath).toBe('Notes/New.md');
      await new Promise(resolve => window.setTimeout(resolve, 75));
      expect(view.notifyConversationListChanged).toHaveBeenCalledTimes(1);
    });

    it('invalidates deleted targets even when pinned-settings cleanup fails', async () => {
      await plugin.onload();
      const linked = await detachedLinkedContentSession();
      const view = {
        notifyConversationListChanged: vi.fn(),
      };
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>(view)]);
      vi.spyOn(PinnedLinkedContentPathCoordinator.prototype, 'removePaths')
        .mockRejectedValueOnce(new Error('settings unavailable'));

      await expect(plugin['vaultContentEvents'].handleDelete(
        new MockTFile('Notes/Unpinned.md'),
      )).rejects.toThrow('settings unavailable');

      expect(linked.handleDeleted).toHaveBeenCalledWith(
        'Notes/Unpinned.md',
        false,
      );
      await new Promise(resolve => window.setTimeout(resolve, 75));
      expect(view.notifyConversationListChanged).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateConversation', () => {
    it('keeps Linked content creation-only and routes Vault renames explicitly', async () => {
      await plugin.onload();
      const notifyConversationListChanged = vi.fn();
      vi.spyOn(viewsOf(plugin), 'getAllViews').mockReturnValue([partialMock<ChatView>({
        notifyConversationListChanged,
      })]);

      const conv = await chatHostOf(plugin).createConversation({
        linkedContentPath: 'Projects/Initial.md',
      });

      expect(chatHostOf(plugin).getConversationList().find(({ id }) => id === conv.id)?.linkedContentPath)
        .toBe('Projects/Initial.md');
      notifyConversationListChanged.mockClear();

      // The type excludes linkedContentPath; the runtime guard still has to reject it.
      const immutableUpdate = partialMock<Parameters<ClaudianChatFeatureHost['updateConversation']>[1]>({
        linkedContentPath: 'Projects/Updated.md',
      });
      await expect(chatHostOf(plugin).updateConversation(conv.id, immutableUpdate))
        .rejects.toThrow('immutable fields');

      // Vault renames are routed explicitly through the content-event handler
      // (a file rename, so descendants are not included).
      await plugin['vaultContentEvents'].handleRename(
        new MockTFile('Projects/Updated.md'),
        'Projects/Initial.md',
      );
      // The repository change notification is coalesced, so let it flush.
      await new Promise(resolve => window.setTimeout(resolve, 75));

      expect(chatHostOf(plugin).getConversationList().find(({ id }) => id === conv.id)?.linkedContentPath)
        .toBe('Projects/Updated.md');
      expect(notifyConversationListChanged).toHaveBeenCalledTimes(1);

      notifyConversationListChanged.mockClear();
      await chatHostOf(plugin).updateConversation(conv.id, {
        lastActivityAt: 1234,
        titleGenerationStatus: 'failed',
      });

      expect(chatHostOf(plugin).getConversationList().find(({ id }) => id === conv.id)).toMatchObject({
        lastActivityAt: 1234,
        titleGenerationStatus: 'failed',
      });
      expect(notifyConversationListChanged).toHaveBeenCalledTimes(1);
    });

    it('should preserve image data when updating conversation messages', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      const messages = [
        { id: 'msg-plain', role: 'user' as const, content: 'Hello', timestamp: Date.now() },
        {
          id: 'msg-1',
          role: 'user' as const,
          content: 'See attached image',
          timestamp: Date.now(),
          images: [
            {
              id: 'img-1',
              name: 'pasted.png',
              mediaType: 'image/png' as const,
              data: 'YmFzZTY0',
              size: 10,
              source: 'paste' as const,
            },
          ],
        },
      ];

      await chatHostOf(plugin).updateConversation(conv.id, { messages });

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.messages).toEqual(messages);
      expect(updated?.messages[1].images?.[0].data).toBe('YmFzZTY0');
    });

    it('should update conversation sessionId', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation({ providerId: 'kiro' });

      await chatHostOf(plugin).updateConversation(conv.id, { sessionId: 'new-session-id' });

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.sessionId).toBe('new-session-id');
    });

    it('should preserve lastActivityAt for metadata-only updates', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      const originalLastActivityAt = conv.lastActivityAt;

      await chatHostOf(plugin).updateConversation(conv.id, { title: 'Changed' });

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.lastActivityAt).toBe(originalLastActivityAt);
    });
  });

  describe('getConversationList', () => {
    it('should return preview from first user message', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      const initialList = chatHostOf(plugin).getConversationList();
      expect(initialList.length).toBeGreaterThan(0);
      expect(initialList[0]).toHaveProperty('id');
      expect(initialList[0]).toHaveProperty('title');
      expect(initialList[0]).toHaveProperty('messageCount');
      expect(initialList[0]).toHaveProperty('preview');
      await chatHostOf(plugin).updateConversation(conv.id, {
        messages: [
          { id: 'msg-1', role: 'user', content: 'Hello Claude', timestamp: Date.now() },
        ],
      });

      const list = chatHostOf(plugin).getConversationList();
      const meta = list.find(c => c.id === conv.id);

      expect(meta?.preview).toContain('Hello Claude');
    });
  });

  describe('loadSettings with conversations', () => {

    it('should load saved conversations from metadata files', async () => {
      const timestamp = Date.now();
      const saved = {
        id: 'conv-saved-1',
        providerId: 'kiro' as const,
        title: 'Saved Chat',
        createdAt: timestamp,
        lastActivityAt: timestamp,
      };
      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan').mockImplementation(async (options) => {
        options?.onBatch?.(deviceMetadataRecords(saved));
        return { records: deviceMetadataRecords(saved), complete: true, invalidMetadataCount: 0 };
      });
      const loadSpy = mockMetadataSources(saved);

      // data.json is minimal (no state - already migrated)
      (plugin.loadData as Mock).mockResolvedValue({});

      await plugin.onload();

      await chatHostOf(plugin).ensureConversationMetadataLoaded(['conv-saved-1']);
      const loaded = await chatHostOf(plugin).getConversationById('conv-saved-1');
      expect(loaded?.id).toBe('conv-saved-1');
      expect(loaded?.title).toBe('Saved Chat');

      scanSpy.mockRestore();
      loadSpy.mockRestore();
    });

    it('should ignore legacy activeConversationId when no sessions exist', async () => {
      // No sessions exist
      mockApp.vault.adapter.exists.mockResolvedValue(false);
      mockApp.vault.adapter.list.mockResolvedValue({ files: [], folders: [] });

      (plugin.loadData as Mock).mockResolvedValue({
        activeConversationId: 'non-existent',
        migrationVersion: 2,
      });

      await plugin.onload();

      expect(chatHostOf(plugin).getConversationList()).toHaveLength(0);
    });
  });

  describe('auto-archive inactive sessions', () => {
    const clock = testClock();
    const inactiveFor = (days: number): number => clock().getTime() - days * 86_400_000;
    const sessions = [
      { id: 'stale-session', providerId: 'kiro' as const, title: 'Stale', createdAt: inactiveFor(21), lastActivityAt: inactiveFor(20) },
      { id: 'recent-session', providerId: 'kiro' as const, title: 'Recent', createdAt: inactiveFor(3), lastActivityAt: inactiveFor(2) },
      { id: 'pinned-stale-session', providerId: 'kiro' as const, title: 'Pinned', createdAt: inactiveFor(21), lastActivityAt: inactiveFor(20), isPinned: true },
      { id: 'second-stale-session', providerId: 'kiro' as const, title: 'Second stale', createdAt: inactiveFor(31), lastActivityAt: inactiveFor(30) },
    ];

    async function loadAllSessions(settings: Record<string, unknown>): Promise<Map<string, string>> {
      const files = installVaultFiles({ '.obsidian/plugins/kirodian/kirodian-settings.json': JSON.stringify(settings) });
      vi.spyOn(SessionStorage.prototype, 'scan').mockImplementation(async (options) => {
        options?.onBatch?.(deviceMetadataRecords(...sessions));
        return { records: deviceMetadataRecords(...sessions), complete: true, invalidMetadataCount: 0 };
      });
      mockMetadataSources(...sessions);
      await plugin.onload();
      await plugin['sessionMetadata']['loadRemaining']();
      await new Promise(resolve => setImmediate(resolve));
      return files;
    }

    const archivedIds = (): string[] => chatHostOf(plugin).getConversationList()
      .filter(conversation => conversation.isArchived)
      .map(conversation => conversation.id);

    it('archives unpinned sessions past the threshold once all metadata has loaded', async () => {
      const files = await loadAllSessions({ sessionAutoArchiveAfter: '14d' });

      expect(archivedIds()).toEqual(['stale-session', 'second-stale-session']);
      const persisted = JSON.parse(
        files.get(`${getDeviceSessionsPath(getHostnameKey())}/stale-session.meta.json`) ?? '{}',
      );
      expect(persisted.isArchived).toBe(true);
      expect(Notice).toHaveBeenCalledWith('Auto-archived 2 inactive sessions');
    });

    it('skips sessions held by a deferred chat pane that has not mounted its view', async () => {
      mockApp.workspace.getLeavesOfType.mockImplementation((type: string) => (
        type === VIEW_TYPE_CLAUDIAN
          ? [{
              view: {},
              getViewState: () => ({
                type: VIEW_TYPE_CLAUDIAN,
                state: {
                  tabWorkspace: {
                    version: 1,
                    openTabs: [{ tabId: 'deferred-tab', conversationId: 'stale-session' }],
                    activeTabId: 'deferred-tab',
                  },
                },
              }),
            }]
          : []
      ));

      await loadAllSessions({ sessionAutoArchiveAfter: '14d' });

      // The unheld stale session proves the scan ran.
      expect(archivedIds()).toEqual(['second-stale-session']);
    });

    it('does not archive a session whose pin was still being saved when the scan ran', async () => {
      const files = await loadAllSessions({});
      const stalePath = `${getDeviceSessionsPath(getHostnameKey())}/stale-session.meta.json`;
      let releasePinWrite!: () => void;
      const pinWriteGate = new Promise<void>((resolve) => { releasePinWrite = resolve; });
      const write = mockApp.vault.adapter.write.getMockImplementation() ?? (async () => undefined);
      let isFirstStaleWrite = true;
      mockApp.vault.adapter.write.mockImplementation(async (path: string, content: string) => {
        if (path === stalePath && isFirstStaleWrite) {
          isFirstStaleWrite = false;
          await pinWriteGate;
        }
        return write(path, content);
      });

      const pin = chatHostOf(plugin).conversationLifecycle.setPinned(['stale-session'], true);
      await chatHostOf(plugin).mutateSettings((settings) => { settings.sessionAutoArchiveAfter = '7d'; });
      await new Promise(resolve => setImmediate(resolve));
      releasePinWrite();
      await pin;
      await new Promise(resolve => setImmediate(resolve));

      const stale = chatHostOf(plugin).getConversationList().find(({ id }) => id === 'stale-session');
      expect(stale).toMatchObject({ isPinned: true });
      expect(stale?.isArchived).not.toBe(true);
      // The unheld stale session proves the scan ran.
      expect(archivedIds()).toEqual(['second-stale-session']);
      expect(JSON.parse(files.get(stalePath) ?? '{}')).toMatchObject({ isPinned: true });
    });

    it('leaves sessions alone while off and archives when the setting is enabled', async () => {
      await loadAllSessions({});
      expect(archivedIds()).toEqual([]);

      await chatHostOf(plugin).mutateSettings((settings) => { settings.sessionAutoArchiveAfter = '7d'; });
      await new Promise(resolve => setImmediate(resolve));

      expect(archivedIds()).toEqual(['stale-session', 'second-stale-session']);
    });
  });

  describe('Multi-session message loading', () => {
    it('should load messages from previousProviderSessionIds when present', async () => {
      const timestamp = Date.now();

      // Setup conversation with previousProviderSessionIds
      const saved = {
        type: 'meta',
        id: 'conv-multi-session',
        providerId: 'kiro' as const,
        title: 'Multi Session Chat',
        createdAt: timestamp,
        lastActivityAt: timestamp,
        providerState: {
          providerSessionId: 'session-B',
          previousProviderSessionIds: ['session-A'],
        },
      };

      const scanSpy = vi.spyOn(SessionStorage.prototype, 'scan').mockImplementation(async (options) => {
        options?.onBatch?.(deviceMetadataRecords(saved));
        return { records: deviceMetadataRecords(saved), complete: true, invalidMetadataCount: 0 };
      });
      const loadSpy = mockMetadataSources(saved);

      (plugin.loadData as Mock).mockResolvedValue({});

      await plugin.onload();

      await chatHostOf(plugin).ensureConversationMetadataLoaded(['conv-multi-session']);
      const loaded = await chatHostOf(plugin).getConversationById('conv-multi-session');
      expect(loaded?.providerState?.previousProviderSessionIds).toEqual(['session-A']);
      expect(loaded?.providerState?.providerSessionId).toBe('session-B');

      scanSpy.mockRestore();
      loadSpy.mockRestore();
    });

    it('should preserve previousProviderSessionIds through conversation updates', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      await chatHostOf(plugin).updateConversation(conv.id, {
        providerState: {
          providerSessionId: 'session-B',
          previousProviderSessionIds: ['session-A'],
        },
      });

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.providerState?.previousProviderSessionIds).toEqual(['session-A']);
      expect(updated?.providerState?.providerSessionId).toBe('session-B');

      // Further update should preserve previousProviderSessionIds
      await chatHostOf(plugin).updateConversation(conv.id, {
        title: 'Updated Title',
      });

      const afterTitleUpdate = await chatHostOf(plugin).getConversationById(conv.id);
      expect(afterTitleUpdate?.providerState?.previousProviderSessionIds).toEqual(['session-A']);
    });

    it('should handle empty previousProviderSessionIds array', async () => {
      await plugin.onload();

      const conv = await chatHostOf(plugin).createConversation();
      await chatHostOf(plugin).updateConversation(conv.id, {
        providerState: {
          providerSessionId: 'session-A',
          previousProviderSessionIds: [],
        },
      });

      const updated = await chatHostOf(plugin).getConversationById(conv.id);
      expect(updated?.providerState?.previousProviderSessionIds).toEqual([]);
    });
  });


});
