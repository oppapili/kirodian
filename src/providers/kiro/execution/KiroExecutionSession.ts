import { randomUUID } from 'node:crypto';

import type {
  ChatRewindMode,
  ChatRewindPreview,
  ChatRewindResult,
  ProviderExecutionEvent,
  ProviderExecutionRequest,
  ProviderExecutionRun,
  ProviderExecutionSession,
  ProviderRequestedEventScope,
  ProviderSessionConfig,
  ProviderSessionEvent,
  ProviderSessionSnapshot,
  ProviderSessionStatus,
  RewindableExecutionSession,
  SessionAction,
  SessionActionsExecutionSession,
  SessionCompactResult,
  SessionExportArtifact,
  SteerableExecutionSession,
} from '../../../core/execution';
import {
  buildContextFromHistory,
  buildPromptWithHistoryContext,
} from '../../../core/prompt/historyContext';
import { appendExecutionContext, KIRODIAN_INSTRUCTIONS_TAG } from '../../../core/prompt/promptContext';
import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import { normalizeToolResultDetails } from '../../../core/tools/toolResultDetails';
import type { ChatMessage, SlashCommand, UsageInfo } from '../../../core/types';
import { t } from '../../../i18n/i18n';
import {
  type ACPContentBlock,
  ACPExecutionEventNormalizer,
  type ACPForkSessionRequest,
  ACPInteractionController,
  type ACPPromptResponse,
  type ACPSessionConfigOption,
  type ACPSessionModelState,
  type ACPSessionModeState,
  type ACPSessionNotification,
  ACPToolStreamAdapter,
  buildACPUsageInfo,
  JSONRPCErrorResponse,
} from '../../acp';
import {
  decodeKiroConfig,
  getCurrentKiroAgentModesConfig,
  reconcileKiroSessionAgentModesConfig,
  resolveKiroSelectedAgentModeConfig,
} from '../config';
import { resolveKiroSessionDirectory } from '../history/KiroHistoryPathResolver';
import {
  decodeKiroModelId,
  findKiroModel,
  getKiroAvailableReasoningEfforts,
  type KiroDiscoveredModel,
  normalizeKiroDiscoveredModels,
} from '../models';
import {
  buildKiroToolProviderPayload,
  normalizeKiroToolCall,
  normalizeKiroToolName,
  normalizeKiroToolUseResult,
  resolveKiroRawToolName,
} from '../normalization/kiroToolNormalization';
import { resolveKiroACPLaunch } from '../runtime/KiroACPLaunchArgs';
import { waitForKiroCancelDelivery } from '../runtime/KiroCancelDelivery';
import {
  advertisesKiroForkByMessageId,
  assertKiroSessionOpenable,
  KIRO_FORK_EMPTY_SESSION_DETAIL,
  resolveKiroInitializedEngine,
  resolveKiroLaunchEngine,
} from '../runtime/KiroEngine';
import type { KiroLoadedContextStore } from '../runtime/KiroLoadedContext';
import type { KiroModelCatalogCoordinator } from '../runtime/KiroModelCatalogCoordinator';
import { buildKiroRuntimeEnv, computeKiroRuntimeInputHash } from '../runtime/KiroRuntimeEnvironment';
import { KiroSessionNotificationMirrorDeduplicator } from '../runtime/KiroSessionNotificationMirrorDeduplicator';
import { parseKiroAvailableCommandsUpdate, parseKiroContextUsage, parseKiroTurnCost } from '../runtime/KiroSessionNotifications';
import { KIRO_ACCEPT_EDITS_MODE, type KiroEngine, parseKiroProviderState } from '../types';
import { ensureKiroSupervisedApproval, resolveKiroPermission } from './KiroApproval';
import { applyKiroConsent } from './KiroApprovalConsent';
import { KiroToolCallMemory, presentKiroPermission } from './KiroApprovalDiff';
import {
  appendKiroCheckpointTurn,
  inspectKiroCheckpoints,
  KIRO_CHECKPOINT_REVERT_METHOD,
  KiroCheckpointRecorder,
  type KiroCheckpointVerdict,
  truncateKiroCheckpointRecords,
} from './KiroCheckpoints';
import type {
  KiroExecutionNativeConnection,
  KiroExecutionNativeFactory,
} from './KiroExecutionBackend';
import { KiroExecutionInteractionRouter } from './KiroExecutionInteractionRouter';
import {
  assertKiroCompactSucceeded,
  KIRO_SESSION_ACTION_METHODS,
  parseKiroExportResult,
  readKiroExtensionMethods,
  resolveKiroSessionActions,
} from './KiroSessionActions';
import {
  applyKiroV3Configuration,
  applyKiroV3Mode,
  hasKiroModelConfigOption,
  type KiroV3SessionState,
  pickKiroV3InitialModeId,
} from './KiroSessionConfigOptions';
import {
  normalizeKiroModelUpdateMetadata,
  normalizeKiroSessionModelMetadata,
  normalizeKiroSetModelMetadata,
} from './KiroSessionModelMetadata';
import { normalizeKiroSessionModeMetadata } from './KiroSessionModeMetadata';

interface KiroExecutionSessionOptions {
  readonly loadedContextStore?: KiroLoadedContextStore;
  readonly modelCatalogCoordinator?: Pick<KiroModelCatalogCoordinator, 'mergeLiveModels'>;
  readonly nativeFactory: KiroExecutionNativeFactory;
  readonly resolvePromptIndex?: (
    sessionDirectory: string,
    providerSessionId: string,
    assistantMessageId: string,
  ) => Promise<number | null>;
}

class ExecutionEventQueue implements AsyncIterable<ProviderExecutionEvent> {
  private closed = false;
  private readonly items: ProviderExecutionEvent[] = [];
  private readonly waiters: Array<(result: IteratorResult<ProviderExecutionEvent>) => void> = [];

  constructor(private readonly onReturn: () => void) {}

  push(event: ProviderExecutionEvent): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ done: false, value: event });
    else this.items.push(event);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ done: true, value: undefined });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<ProviderExecutionEvent> {
    return {
      next: async () => {
        const item = this.items.shift();
        if (item) return { done: false, value: item };
        if (this.closed) return { done: true, value: undefined };
        return new Promise(resolve => this.waiters.push(resolve));
      },
      return: async () => {
        this.onReturn();
        this.close();
        return { done: true, value: undefined };
      },
    };
  }
}

class KiroExecutionRunState implements ProviderExecutionRun {
  readonly events: AsyncIterable<ProviderExecutionEvent>;
  private readonly queue: ExecutionEventQueue;
  private terminal = false;

  constructor(
    readonly executionId: string,
    readonly turnId: string,
    private readonly cancelCallback: () => void,
  ) {
    this.queue = new ExecutionEventQueue(cancelCallback);
    this.events = this.queue;
  }

  cancel(): void {
    this.cancelCallback();
  }

  emit(event: ProviderExecutionEvent): void {
    if (!this.terminal) this.queue.push(event);
  }

  finish(event: ProviderExecutionEvent): void {
    if (this.terminal) return;
    this.terminal = true;
    this.queue.push(event);
    this.queue.close();
  }

  get isTerminal(): boolean {
    return this.terminal;
  }
}

interface ActiveExecution {
  acceptingLiveOutput: boolean;
  readonly abortController: AbortController;
  accepted: boolean;
  readonly cancellationGeneration: number;
  /** First main-agent reply message id of this turn (`_meta.kiro.replayId`); the anchor a fork resumes at. */
  nativeAssistantId?: string;
  readonly normalizer: ACPExecutionEventNormalizer;
  readonly request: ProviderExecutionRequest;
  readonly run: KiroExecutionRunState;
  sequence: number;
}

interface KiroNativeOwner {
  /** The engine that answered `initialize`; set once startup completes. */
  engine: KiroEngine;
  /** Whether `initialize` advertised `session/fork` with `_meta.kiro.messageId`. */
  forkByMessageId: boolean;
  readonly generation: number;
  initialized: boolean;
  loadedSessionConfigurationKey: string | null;
  loadedSessionId: string | null;
  loadedContextUnsubscribe: () => void;
  modeUnsubscribe: () => void;
  readonly modelContextKey: string;
  modelsUnsubscribe: () => void;
  readonly native: KiroExecutionNativeConnection;
  notificationUnsubscribe: () => void;
  /** Session actions the CLI advertised in `initialize`; empty on V2. */
  sessionActions: readonly SessionAction[];
  shutdownFlight: Promise<void> | null;
}

export class KiroExecutionSession
implements
ProviderExecutionSession,
SteerableExecutionSession,
RewindableExecutionSession,
SessionActionsExecutionSession {
  readonly providerId = 'kiro' as const;
  readonly sessionInstanceId = randomUUID();

  private active: ActiveExecution | null = null;
  private cancellationFlight: Promise<void> | null = null;
  private cancellationGeneration = 0;
  private disposalFlight: Promise<void> | null = null;
  private disposed = false;
  /** Set only while the current session advertises a `model` config option (V3). */
  private v3State: KiroV3SessionState | null = null;
  private forkCreationFlight: Promise<string> | null = null;
  private nativeGeneration = 0;
  private nativeOwner: KiroNativeOwner | null = null;
  private nativeStartupFlight: Promise<KiroExecutionNativeConnection> | null = null;
  private quarantineGeneration = 0;
  private readonly interactionController: ACPInteractionController;
  private readonly interactionRouter: KiroExecutionInteractionRouter;
  private readonly listeners = new Set<(event: ProviderSessionEvent) => void>();
  private readonly mirrorDeduplicator = new KiroSessionNotificationMirrorDeduplicator();
  private readonly toolCallMemory = new KiroToolCallMemory();
  /** File writes of the running V3 turn; becomes one entry of `providerState.checkpoints` when the turn ends. */
  private checkpointRecorder: KiroCheckpointRecorder | null = null;
  private nativeConversationContextEstablished: boolean;
  private readonly providerStateDeletes = new Set<string>();
  private providerSessionId: string | undefined;
  private providerState: Readonly<Record<string, unknown>>;
  private forkApplied = false;
  private revision = 0;
  private snapshot: ProviderSessionSnapshot;
  /** Latest commands/skills pushed over `_kiro.dev/commands/available`; read by the coordinator's command discovery. */
  #commandSnapshot: readonly SlashCommand[] | undefined;

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly config: ProviderSessionConfig,
    private readonly options: KiroExecutionSessionOptions,
  ) {
    this.providerSessionId = config.resumeSeed?.providerSessionId;
    const providerState = parseKiroProviderState(config.resumeSeed?.providerState);
    this.providerState = { ...providerState };
    this.nativeConversationContextEstablished = Boolean(providerState.forkSource)
      || Boolean(
        this.providerSessionId
        && providerState.nativeConversationContextEstablished !== false,
      );
    this.snapshot = this.createSnapshot('idle');
    this.interactionController = new ACPInteractionController({
      getTurnId: () => this.active?.run.turnId ?? null,
      interactionPort: config.interactionPort,
      presentPermission: request => presentKiroPermission(request, this.toolCallMemory),
      sessionInstanceId: this.sessionInstanceId,
    });
    this.interactionRouter = new KiroExecutionInteractionRouter(
      config.interactionPort,
      this.sessionInstanceId,
      () => this.active?.run.turnId ?? null,
      () => this.providerSessionId,
    );
  }

  execute(request: ProviderExecutionRequest): ProviderExecutionRun {
    if (this.disposed) throw new Error('Kiro execution session is disposed.');
    if (this.active) throw new Error('Kiro execution session is already executing.');
    const run = new KiroExecutionRunState(
      randomUUID(),
      randomUUID(),
      () => { void this.cancelRun(run, 'cancelled'); },
    );
    const active: ActiveExecution = {
      acceptingLiveOutput: false,
      abortController: new AbortController(),
      accepted: false,
      cancellationGeneration: this.cancellationGeneration,
      normalizer: new ACPExecutionEventNormalizer({
        mapUsage: usage => buildACPUsageInfo({ contextWindow: usage }),
        scope: {
          executionId: run.executionId,
          kind: 'requested',
          sessionInstanceId: this.sessionInstanceId,
          turnId: run.turnId,
        },
        toolStreamAdapter: createKiroToolStreamAdapter(),
      }),
      request,
      run,
      sequence: 0,
    };
    this.active = active;
    this.updateSnapshot('executing');
    this.emitCurrentSnapshot();
    const onAbort = (): void => { void this.cancelRun(run, 'aborted'); };
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) {
      request.signal.removeEventListener('abort', onAbort);
      onAbort();
    } else {
      void this.performExecution(active).finally(() => {
        request.signal.removeEventListener('abort', onAbort);
      });
    }
    return run;
  }

  cancel(): void {
    const run = this.active?.run;
    if (run) void this.cancelRun(run, 'cancelled');
  }

  getSnapshot(): ProviderSessionSnapshot {
    return this.snapshot;
  }

  getStatus(): ProviderSessionStatus {
    return this.snapshot.status;
  }

  onEvent(listener: (event: ProviderSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getCommandSnapshot(): readonly SlashCommand[] | undefined {
    return this.#commandSnapshot;
  }

  dispose(): Promise<void> {
    if (this.disposalFlight) return this.disposalFlight;
    this.disposed = true;
    this.quarantineGeneration += 1;
    this.disposalFlight = (async () => {
      const active = this.active;
      if (active) await this.cancelRun(active.run, 'session-disposed');
      if (this.cancellationFlight) await this.cancellationFlight;
      await this.shutdownNative();
      this.interactionController.dispose();
      this.interactionRouter.dismissAll('session-disposed');
      this.listeners.clear();
      this.updateSnapshot('disposed');
    })();
    return this.disposalFlight;
  }

  /** Idle, loaded sessions only: the extension methods act on the native session that exists now. */
  get availableSessionActions(): readonly SessionAction[] {
    const owner = this.nativeOwner;
    return !this.active && owner?.initialized && owner.native.callExtension
      && this.providerSessionId && owner.loadedSessionId === this.providerSessionId
      ? owner.sessionActions
      : [];
  }

  async compactSession(): Promise<SessionCompactResult> {
    const { native, sessionId } = this.requireSessionAction('compact');
    let usage: UsageInfo | undefined;
    const unsubscribe = native.onNotification(notification => {
      if (notification.sessionId === sessionId) usage = parseKiroContextUsage(notification.update) ?? usage;
    });
    try {
      assertKiroCompactSucceeded(await native.callExtension!(KIRO_SESSION_ACTION_METHODS.compact, { sessionId }));
    } finally {
      unsubscribe();
    }
    return usage ? { usage } : {};
  }

  async exportSession(): Promise<SessionExportArtifact> {
    const { native, sessionId } = this.requireSessionAction('export');
    return parseKiroExportResult(await native.callExtension!(KIRO_SESSION_ACTION_METHODS.export, { sessionId }));
  }

  private requireSessionAction(action: SessionAction): {
    native: KiroExecutionNativeConnection;
    sessionId: string;
  } {
    const owner = this.nativeOwner;
    if (!this.availableSessionActions.includes(action) || !owner || !this.providerSessionId) {
      throw new Error(`Kiro cannot ${action} this session right now.`);
    }
    return { native: owner.native, sessionId: this.providerSessionId };
  }

  async steer(request: ProviderExecutionRequest): Promise<boolean> {
    const active = this.active;
    const native = this.nativeOwner?.initialized ? this.nativeOwner.native : null;
    if (
      !active
      || this.isCancellationRequested(active)
      || !native?.interject
      || !this.providerSessionId
      || request.signal.aborted
    ) return false;
    const blocks = buildPromptBlocks(request);
    await native.interject({
      content: blocks,
      interjectionId: randomUUID(),
      sessionId: this.providerSessionId,
      text: blocks.filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n'),
    }, request.signal);
    return true;
  }

  async setMode(mode: string): Promise<boolean> {
    if (this.disposed) return false;
    if (mode !== 'plan' && mode !== 'default' && mode !== 'normal') return false;
    try {
      const native = await this.ensureNative();
      const sessionId = await this.ensureSession(native, undefined);
      const kiroModeId = mode === 'plan' ? 'kiro_planner' : 'kiro_default';
      if (this.v3State) {
        if (await applyKiroV3Mode(native, sessionId, this.v3State, kiroModeId)) return false;
      } else {
        await native.setMode({ modeId: kiroModeId, sessionId });
      }
      this.updateSnapshot(this.active ? 'executing' : 'idle');
      return true;
    } catch {
      return false;
    }
  }

  async previewRewind(
    userMessageId: string,
    assistantMessageId: string | undefined,
    mode: ChatRewindMode = 'conversation',
  ): Promise<ChatRewindPreview> {
    return this.isV3Conversation()
      ? this.performV3Rewind(userMessageId, mode, false)
      : this.performRewind(assistantMessageId, mode, false);
  }

  async rewind(
    userMessageId: string,
    assistantMessageId: string | undefined,
    mode: ChatRewindMode = 'conversation',
  ): Promise<ChatRewindResult> {
    const result = this.isV3Conversation()
      ? await this.performV3Rewind(userMessageId, mode, true)
      : await this.performRewind(assistantMessageId, mode, true);
    return {
      ...result,
      sessionStrategy: 'preserve-provider-session',
    };
  }

  private async performExecution(active: ActiveExecution): Promise<void> {
    if (active.request.toolPolicy.kind === 'allow-list') {
      this.updateSnapshot('invalidated', {
        message: 'Exact Kiro tool allow-list enforcement is unavailable.',
        reason: 'configuration-changed',
        recoverable: false,
      });
      this.emitCurrentSnapshot();
      active.run.finish({
        category: 'configuration',
        message: 'Kiro does not support reliable exact allow-list enforcement.',
        recoverable: false,
        scope: this.nextScope(active),
        type: 'execution_error',
      });
      active.normalizer.dispose();
      if (this.active === active) this.active = null;
      return;
    }
    try {
      if (this.cancellationFlight) await this.cancellationFlight;
      if (this.isCancellationRequested(active)) return;
      const startedNative = await this.ensureNative(active);
      if (this.isCancellationRequested(active)) return;
      const sessionId = await this.ensureSession(startedNative, active.request, active);
      if (this.isCancellationRequested(active)) return;
      // ensureSession may have replaced the process; later calls need the live one.
      const native = await this.ensureNative(active);
      await this.applyConfiguration(native, sessionId, active.request, active);
      if (this.isCancellationRequested(active)) return;
      active.normalizer.reset();
      active.acceptingLiveOutput = true;
      this.checkpointRecorder = new KiroCheckpointRecorder();
      const response = await native.prompt({
        prompt: buildPromptBlocks(
          active.request,
          !this.nativeConversationContextEstablished,
          !this.nativeConversationContextEstablished,
        ),
        sessionId,
      });
      if (this.isCancellationRequested(active)) return;
      this.accept(active, response);
      this.finishCompleted(active, response);
    } catch (error) {
      if (this.isCancellationRequested(active)) return;
      this.commitCheckpointTurn(undefined, true);
      const category = classifyError(error);
      const loginRequired = isLoginRequiredError(error);
      const errorDetails = loginRequired && error instanceof Error
        ? error.message
        : describeErrorResponse(error);
      this.updateSnapshot('invalidated', {
        message: error instanceof Error ? error.message : String(error),
        reason: category === 'provider-session-missing'
          ? 'provider-session-missing'
          : category === 'transport'
            ? 'transport-closed'
            : 'provider-error',
        recoverable: true,
      });
      this.emitCurrentSnapshot();
      active.run.finish({
        category: loginRequired ? 'authentication' : category,
        message: loginRequired
          ? t('chat.loginRequired')
          : error instanceof Error ? error.message : String(error),
        ...(errorDetails ? { details: errorDetails } : {}),
        ...(category === 'provider-session-missing' && this.providerSessionId
          ? { missingProviderSessionId: this.providerSessionId }
          : {}),
        recoverable: true,
        scope: this.nextScope(active),
        type: 'execution_error',
      });
      active.normalizer.dispose();
      this.active = null;
    }
  }

  private async ensureNative(
    active?: ActiveExecution,
  ): Promise<KiroExecutionNativeConnection> {
    const currentOwner = this.nativeOwner;
    if (
      !this.nativeStartupFlight
      && currentOwner?.initialized
      && currentOwner.native.isAlive?.() !== false
    ) return currentOwner.native;
    let startupFlight = this.nativeStartupFlight;
    if (!startupFlight) {
      startupFlight = this.startNative(this.quarantineGeneration);
      this.nativeStartupFlight = startupFlight;
      startupFlight.then(
        () => {
          if (this.nativeStartupFlight === startupFlight) this.nativeStartupFlight = null;
        },
        () => {
          if (this.nativeStartupFlight === startupFlight) this.nativeStartupFlight = null;
        },
      );
    }
    const native = await startupFlight;
    this.throwIfCancellationRequested(active);
    return native;
  }

  private async startNative(
    quarantineGeneration: number,
  ): Promise<KiroExecutionNativeConnection> {
    const previousOwner = this.nativeOwner;
    if (previousOwner) await this.shutdownNativeOwner(previousOwner);
    const command = await this.host.resolveCliPath() ?? 'kiro-cli';
    const env = buildKiroRuntimeEnv(this.host.environmentText, command);
    const selectedEngine = decodeKiroConfig(this.host.config, this.host.selection).acpEngine;
    const { args, engineFlagSupported } = await resolveKiroACPLaunch(
      { command, cwd: this.config.workingDirectory, env },
      selectedEngine,
    );
    if (quarantineGeneration !== this.quarantineGeneration || this.disposed) {
      throw new Error('Kiro native startup was cancelled.');
    }
    if (selectedEngine === 'v3' && !engineFlagSupported) {
      this.active?.run.emit({
        level: 'warning',
        message: t('settings.kiro.acpEngine.olderCli'),
        scope: this.nextScope(this.active),
        type: 'notice',
      });
    }
    const generation = ++this.nativeGeneration;
    const native = this.options.nativeFactory.create({
      args,
      command,
      cwd: this.config.workingDirectory,
      env,
      requestPermission: (request, signal) => {
        // YOLO / unrestricted: auto-approve every tool request without prompting.
        // Kiro has no persistent trust mode over ACP, so we approve client-side
        // (equivalent to `kiro-cli acp --trust-all-tools`) rather than restarting
        // the native process. This lets the YOLO toggle take effect immediately,
        // mid-session, without a reconnect.
        const policy = this.active?.request.toolPolicy.kind;
        const autoApprove = policy === 'unrestricted'
          || this.active?.request.configuration.permissionMode === 'yolo';
        const resolution = resolveKiroPermission(
          request,
          policy,
          autoApprove,
          this.active?.request.configuration.permissionMode === KIRO_ACCEPT_EDITS_MODE,
        );
        if (resolution.kind === 'respond') return Promise.resolve(resolution.response);
        return this.interactionController.requestPermission(
          resolution.request,
          signal ?? this.active?.abortController.signal,
        ).then(response => applyKiroConsent(response, resolution.consent));
      },
      requestExtension: (method, params, signal) => this.interactionRouter.handle(
        method,
        params,
        signal ?? this.active?.abortController.signal,
      ),
      version: this.host.clientVersion ?? '0.0.0',
    });
    const owner: KiroNativeOwner = {
      engine: resolveKiroLaunchEngine(args),
      forkByMessageId: false,
      generation,
      initialized: false,
      loadedSessionConfigurationKey: null,
      loadedSessionId: null,
      loadedContextUnsubscribe: () => {},
      modeUnsubscribe: () => {},
      modelContextKey: computeKiroRuntimeInputHash(
        decodeKiroConfig(this.host.config, this.host.selection),
        this.host.environmentText,
      ),
      modelsUnsubscribe: () => {},
      native,
      notificationUnsubscribe: () => {},
      sessionActions: [],
      shutdownFlight: null,
    };
    this.nativeOwner = owner;
    try {
      this.mirrorDeduplicator.reset();
      owner.notificationUnsubscribe = native.onNotification((notification, source) => {
        if (this.isCurrentNativeOwner(owner)) this.handleNotification(notification, source);
      });
      owner.loadedContextUnsubscribe = native.onLoadedContext?.(event => {
        if (!this.isCurrentNativeOwner(owner)) return;
        const failed = this.options.loadedContextStore?.apply(event) ?? [];
        if (failed.length > 0) this.emitMcpFailureNotice(failed);
      }) ?? (() => {});
      owner.modeUnsubscribe = native.onModeChanged?.(mode => {
        if (!this.isCurrentNativeOwner(owner)) return;
        this.updateSnapshot(this.active ? 'executing' : 'idle');
        this.emitPermissionMode(mode);
      }) ?? (() => {});
      owner.modelsUnsubscribe = native.onModelsChanged?.(models => {
        if (!this.isCurrentNativeOwner(owner)) return;
        void this.publishModelUpdate(owner, models).catch(() => {
          // Catalog synchronization is best-effort and cannot disrupt the session.
        });
      }) ?? (() => {});
      const initializeResponse = await native.initialize();
      owner.engine = resolveKiroInitializedEngine(selectedEngine, initializeResponse ?? undefined);
      owner.forkByMessageId = advertisesKiroForkByMessageId(initializeResponse ?? undefined);
      if (
        quarantineGeneration !== this.quarantineGeneration
        || this.disposed
        || !this.isCurrentNativeOwner(owner)
      ) {
        throw new Error('Kiro native startup was cancelled.');
      }
      owner.sessionActions = resolveKiroSessionActions(readKiroExtensionMethods(initializeResponse));
      owner.initialized = true;
      return native;
    } catch (error) {
      try {
        await this.shutdownNativeOwner(owner);
      } catch {
        // Startup cleanup cannot replace the error that initiated quarantine.
      }
      throw error;
    }
  }

  private async ensureSession(
    native: KiroExecutionNativeConnection,
    request: ProviderExecutionRequest | undefined,
    active?: ActiveExecution,
  ): Promise<string> {
    const owner = this.getNativeOwner(native);
    const sessionConfigurationKey = request
      ? this.buildSessionConfigurationKey(request)
      : null;
    if (this.providerSessionId) {
      if (owner.loadedSessionId === this.providerSessionId) {
        if (
          request
          && owner.loadedSessionConfigurationKey !== sessionConfigurationKey
        ) {
          await this.shutdownNative();
          this.throwIfCancellationRequested(active);
          const replacement = await this.ensureNative(active);
          return this.ensureSession(replacement, request, active);
        }
        return this.providerSessionId;
      }
      const targetSessionId = this.providerSessionId;
      return this.loadProviderSession(
        native,
        targetSessionId,
        request,
        active,
        sessionConfigurationKey,
      );
    }
    const state = parseKiroProviderState(this.providerState);
    if (state.forkSource && !this.forkApplied) {
      // The child belongs to the engine of its parent, and only V3 can fork.
      assertKiroSessionOpenable(state.engine, owner.engine, state.forkSource.sessionId);
      if (!owner.forkByMessageId || !native.forkSession) {
        throw new Error(t('chat.fork.errorKiroUnsupported'));
      }
      const sessionId = await this.createForkSession(
        native,
        state.forkSource.sessionId,
        {
          _meta: { kiro: { messageId: state.forkSource.resumeAt } },
          cwd: this.config.workingDirectory,
          mcpServers: [],
          sessionId: state.forkSource.sessionId,
        },
      );
      this.throwIfCancellationRequested(active);
      if (this.disposed) throw new KiroExecutionCancellationError();
      return this.loadProviderSession(
        native,
        sessionId,
        request,
        active,
        sessionConfigurationKey,
      );
    }
    const response = await native.newSession({
      _meta: buildSessionMeta(request, owner.engine, this.resolveInitialV3ModeId(owner, request)),
      cwd: this.config.workingDirectory,
      mcpServers: [],
    });
    this.throwIfCancellationRequested(active);
    await ensureKiroSupervisedApproval(native, response.sessionId, response.configOptions);
    this.throwIfCancellationRequested(active);
    this.captureV3SessionState(response);
    this.captureProviderSession(response.sessionId, null);
    this.setNativeConversationContextEstablished(false);
    owner.loadedSessionId = response.sessionId;
    owner.loadedSessionConfigurationKey = sessionConfigurationKey;
    this.updateSnapshot(this.active ? 'executing' : 'idle');
    this.emitCurrentSnapshot();
    await this.publishSessionModels(response, owner.modelContextKey);
    this.publishSessionModes(response);
    this.throwIfCancellationRequested(active);
    return response.sessionId;
  }

  private async loadProviderSession(
    native: KiroExecutionNativeConnection,
    targetSessionId: string,
    request: ProviderExecutionRequest | undefined,
    active: ActiveExecution | undefined,
    sessionConfigurationKey: string | null,
  ): Promise<string> {
    const owner = this.getNativeOwner(native);
    assertKiroSessionOpenable(
      parseKiroProviderState(this.providerState).engine,
      owner.engine,
      targetSessionId,
    );
    const response = await native.loadSession({
      _meta: buildSessionMeta(request, owner.engine),
      cwd: this.config.workingDirectory,
      mcpServers: [],
      sessionId: targetSessionId,
    });
    this.throwIfCancellationRequested(active);
    const loadedSessionId = response.sessionId ?? targetSessionId;
    await ensureKiroSupervisedApproval(native, loadedSessionId, response.configOptions);
    this.throwIfCancellationRequested(active);
    this.captureV3SessionState(response);
    this.captureProviderSession(
      loadedSessionId,
      typeof this.providerState.sessionDirectory === 'string'
        ? this.providerState.sessionDirectory
        : undefined,
    );
    owner.loadedSessionId = loadedSessionId;
    owner.loadedSessionConfigurationKey = sessionConfigurationKey;
    this.updateSnapshot(this.active ? 'executing' : 'idle');
    this.emitCurrentSnapshot();
    await this.publishSessionModels(response, owner.modelContextKey);
    this.publishSessionModes(response);
    this.throwIfCancellationRequested(active);
    return loadedSessionId;
  }

  /**
   * The mode to hand to a V3 `session/new` so it is active before the first prompt. The modes
   * persisted from earlier sessions are the only confirmation available (`initialize` lists
   * none), so a first-ever session passes nothing and `applyConfiguration` sets the mode.
   * V2 ignores `_meta.kiro`, so it is not sent there.
   */
  private resolveInitialV3ModeId(
    owner: KiroNativeOwner,
    request: ProviderExecutionRequest | undefined,
  ): string | null {
    if (owner.engine !== 'v3' || !request) return null;
    const requested = resolveKiroSelectedAgentModeConfig(this.host.config, this.host.selection)
      ?? resolveKiroNativeMode(request);
    const known = decodeKiroConfig(this.host.config, this.host.selection).currentAgentModes?.modes ?? [];
    return pickKiroV3InitialModeId(requested, new Set(known.map(mode => mode.id)));
  }

  private buildSessionConfigurationKey(request: ProviderExecutionRequest): string {
    // yoloMode is deliberately not part of the key: YOLO is applied client-side by
    // approving requests (see requestPermission), so toggling it must not restart kiro-cli.
    // Accept file changes is the exception: its `edit-workspace` preset is seeded only by
    // `session/new` / `session/load`, so toggling it restarts kiro-cli and reloads the session.
    return JSON.stringify({
      acceptEdits: request.configuration.permissionMode === KIRO_ACCEPT_EDITS_MODE,
      // A changed engine setting restarts the native process on the next turn.
      engine: decodeKiroConfig(this.host.config, this.host.selection).acpEngine,
      // The Obsidian instructions are not part of the key: they travel in the first prompt
      // (see buildInstructionsTail), so changing them cannot be applied by restarting kiro-cli.
    });
  }

  private async applyConfiguration(
    native: KiroExecutionNativeConnection,
    sessionId: string,
    request: ProviderExecutionRequest,
    active: ActiveExecution,
  ): Promise<void> {
    const rawModel = request.configuration.model
      ? decodeKiroModelId(request.configuration.model)
      : null;
    // The explicit Agent selector wins over the permission-toggle-derived mode.
    // resolveKiroSelectedAgentMode only returns an id present in the persisted
    // availableModes snapshot, so it can never send an unknown id (which Kiro
    // rejects with a JSON-RPC Internal error). It falls back to null when nothing
    // is selected, at which point the permission mapping drives the mode as before.
    const requestedMode = resolveKiroSelectedAgentModeConfig(this.host.config, this.host.selection)
      ?? resolveKiroNativeMode(request);
    if (this.v3State) {
      // V3 sessions reject session/set_model and ignore unknown mode ids, so they take a
      // separate path keyed on the session's own advertised options (not the engine).
      const notices = await applyKiroV3Configuration(native, sessionId, this.v3State, {
        effortCandidates: this.listReasoningEffortCandidates(rawModel, request.configuration.reasoning),
        mode: requestedMode,
        model: rawModel,
      });
      this.throwIfCancellationRequested(active);
      for (const message of notices) {
        active.run.emit({
          level: 'warning',
          message,
          providerPayload: { kiroModeNotSent: message },
          scope: this.nextScope(active),
          type: 'notice',
        });
      }
      return;
    }
    if (rawModel) {
      // The request can predate model discovery, so validate again after
      // ensureSession has published the live model catalog.
      const reasoningEffort = this.resolveReasoningEffort(
        rawModel,
        request.configuration.reasoning ?? undefined,
      );
      const response = await native.setModel({
        ...(reasoningEffort
          ? { _meta: { reasoningEffort } }
          : {}),
        modelId: rawModel,
        sessionId,
      });
      this.throwIfCancellationRequested(active);
      const model = normalizeKiroSetModelMetadata(rawModel, response._meta);
      if (model) {
        await this.mergeModelMetadataBestEffort(
          [model],
          undefined,
          this.getNativeOwner(native).modelContextKey,
        );
        this.throwIfCancellationRequested(active);
      }
    }
    if (requestedMode) {
      await native.setMode({
        modeId: requestedMode,
        sessionId,
      });
      this.throwIfCancellationRequested(active);
    }
  }

  private listReasoningEffortCandidates(
    rawModel: string | null,
    requested: string | null | undefined,
  ): string[] {
    if (!rawModel) return [];
    const preferred = decodeKiroConfig(this.host.config, this.host.selection)
      .preferredReasoningByModel[rawModel];
    return [requested, preferred]
      .map(value => value?.trim() ?? '')
      .filter(Boolean);
  }

  private captureV3SessionState(response: {
    configOptions?: ACPSessionConfigOption[] | null;
    modes?: ACPSessionModeState | null;
  }): void {
    const options = response.configOptions;
    // The engine that answered `initialize` decides, not the options: V3 rejects
    // `session/set_model` whatever its session response lists, so a V3 session whose response
    // lacks a model option (or all options) must still never fall back to the V2 path.
    // An option list that names a model keeps marking V3 for a launch whose engine is unknown.
    if (this.nativeOwner?.engine !== 'v3' && (!options || !hasKiroModelConfigOption(options))) {
      this.v3State = null;
      return;
    }
    const { currentModeId, modes } = normalizeKiroSessionModeMetadata(response);
    this.v3State = {
      configOptions: options ?? [],
      currentModeId,
      modeIds: new Set(modes.map(mode => mode.id)),
    };
  }

  private resolveReasoningEffort(
    rawModelId: string,
    requestedReasoning: string | undefined,
  ): string | null {
    const settings = decodeKiroConfig(this.host.config, this.host.selection);
    const model = findKiroModel(settings.currentCatalog?.models ?? [], rawModelId);
    if (model?.reasoningMetadataResolved !== true) return null;
    const advertisedValues = getKiroAvailableReasoningEfforts(model)
      .map(effort => effort.value);
    const requested = requestedReasoning?.trim() ?? '';
    if (!requested) return null;
    if (advertisedValues.includes(requested)) return requested;

    const preferred = settings.preferredReasoningByModel[rawModelId]?.trim() ?? '';
    return advertisedValues.includes(preferred) ? preferred : null;
  }

  private handleNotification(
    notification: ACPSessionNotification,
    source: 'extension' | 'standard',
  ): void {
    const active = this.active;
    if (
      this.disposed
      || !active
      || this.isCancellationRequested(active)
      || notification.sessionId !== this.providerSessionId
      || !this.mirrorDeduplicator.shouldProcess(notification, source)
    ) return;
    this.toolCallMemory.observe(notification.update);
    this.checkpointRecorder?.observe(notification.update);
    if (isTurnCompleted(notification.update)) return;
    const contextUsage = parseKiroContextUsage(notification.update) ?? parseKiroTurnCost(notification.update);
    if (contextUsage) {
      if (!active.acceptingLiveOutput) return;
      this.accept(active);
      active.run.emit({
        providerPayload: notification.update,
        scope: this.nextScope(active),
        type: 'usage_updated',
        usage: contextUsage,
      });
      return;
    }
    if (active.acceptingLiveOutput) active.nativeAssistantId ??= readKiroReplyMessageId(notification.update);
    const result = active.normalizer.normalize(notification.update);
    if (result.metadata?.type === 'commands') {
      // V3 frames list sub-agents next to skills; keep only the skills there.
      const update = notification.update;
      const v3Skills = update.sessionUpdate === 'available_commands_update'
        ? parseKiroAvailableCommandsUpdate(update.availableCommands)
        : null;
      this.#commandSnapshot = v3Skills ?? [...result.metadata.commands];
      return;
    }
    if (result.metadata?.type === 'config_options') {
      const owner = this.nativeOwner;
      if (owner) void this.publishModelsFromConfig(result.metadata.configOptions, owner);
      return;
    }
    if (result.metadata?.type === 'current_mode') return;
    if (!active.acceptingLiveOutput) return;
    this.accept(active);
    for (const event of result.events) {
      active.run.emit({
        ...event,
        scope: this.nextScope(active),
      });
    }
  }

  private accept(active: ActiveExecution, response?: ACPPromptResponse): void {
    if (active.accepted) return;
    active.accepted = true;
    if (!this.nativeConversationContextEstablished) {
      this.setNativeConversationContextEstablished(true);
      this.updateSnapshot('executing');
      this.emitCurrentSnapshot();
    }
    active.run.emit({
      accepted: true,
      ...(response?.userMessageId ? { nativeUserMessageId: response.userMessageId } : {}),
      scope: this.nextScope(active),
      type: 'turn_started',
    });
  }

  private finishCompleted(active: ActiveExecution, response: ACPPromptResponse): void {
    this.commitCheckpointTurn(response.userMessageId ?? undefined, false);
    this.updateSnapshot('idle');
    this.emitCurrentSnapshot();
    active.run.finish({
      ...(active.nativeAssistantId ? { nativeAssistantId: active.nativeAssistantId } : {}),
      providerPayload: response,
      reason: mapStopReason(response.stopReason),
      scope: this.nextScope(active),
      type: 'turn_completed',
    });
    active.normalizer.dispose();
    this.active = null;
  }

  private async cancelRun(run: KiroExecutionRunState, reason: string): Promise<void> {
    const active = this.active;
    if (!active || active.run !== run || run.isTerminal) return;
    if (this.cancellationFlight) return this.cancellationFlight;
    this.cancellationGeneration += 1;
    this.updateSnapshot('cancelling');
    this.emitCurrentSnapshot();
    this.quarantineGeneration += 1;
    active.abortController.abort();
    this.interactionController.dismissAll('cancelled');
    this.interactionRouter.dismissAll('cancelled');
    const native = this.nativeOwner?.native ?? null;
    this.cancellationFlight = (async () => {
      await this.joinForkCreation();
      const sessionId = this.providerSessionId;
      if (native && sessionId) native.cancel(sessionId);
      try {
        await waitForKiroCancelDelivery(
          native?.flush ? { flush: () => native.flush!() } : undefined,
        );
        await this.shutdownNative();
      } catch {
        // Teardown failure cannot replace the already-requested cancellation terminal.
      } finally {
        this.commitCheckpointTurn(undefined, true);
        if (!this.disposed) {
          this.updateSnapshot('invalidated', {
            message: 'The cancelled Kiro process was quarantined and will be replaced.',
            reason: 'cancelled',
            recoverable: true,
          });
          this.emitCurrentSnapshot();
        }
        if (!run.isTerminal) {
          run.finish({
            reason,
            scope: this.nextScope(active),
            type: 'cancelled',
          });
        }
        active.normalizer.dispose();
        if (this.active === active) this.active = null;
      }
    })().finally(() => {
      this.cancellationFlight = null;
    });
    return this.cancellationFlight;
  }

  private isCancellationRequested(active: ActiveExecution): boolean {
    return this.disposed
      || active.cancellationGeneration !== this.cancellationGeneration
      || this.active !== active
      || active.run.isTerminal;
  }

  private throwIfCancellationRequested(active: ActiveExecution | undefined): void {
    if (active && this.isCancellationRequested(active)) {
      throw new KiroExecutionCancellationError();
    }
  }

  private async shutdownNative(): Promise<void> {
    await this.joinForkCreation();
    const startupFlight = this.nativeStartupFlight;
    const owner = this.nativeOwner;
    let shutdownError: Error | null = null;
    if (owner) {
      try {
        await this.shutdownNativeOwner(owner);
      } catch (error) {
        shutdownError = toError(error);
      }
    }
    if (startupFlight) {
      try {
        await startupFlight;
      } catch {
        // The startup caller receives the initiating startup failure.
      }
    }
    const remainingOwner = this.nativeOwner;
    if (remainingOwner) {
      try {
        await this.shutdownNativeOwner(remainingOwner);
      } catch (error) {
        shutdownError ??= toError(error);
      }
    }
    if (shutdownError) throw shutdownError;
  }

  private createForkSession(
    native: KiroExecutionNativeConnection,
    sourceSessionId: string,
    request: ACPForkSessionRequest,
  ): Promise<string> {
    if (this.forkCreationFlight) return this.forkCreationFlight;
    const fork = native.forkSession?.bind(native);
    if (!fork) return Promise.reject(new Error(t('chat.fork.errorKiroUnsupported')));

    const flight = (async () => {
      const response = await fork(request).catch((error: unknown) => {
        // Kiro answers an empty parent with a bare "Internal error" and the reason in `data`.
        if (describeErrorResponse(error)?.includes(KIRO_FORK_EMPTY_SESSION_DETAIL)) {
          throw new Error(t('chat.fork.errorKiroEmptySession'));
        }
        throw error;
      });
      if (!response.sessionId?.trim() || response.sessionId === sourceSessionId) {
        throw new Error('Kiro returned a fork without a child session.');
      }
      this.adoptForkSession(response.sessionId);
      return response.sessionId;
    })();
    this.forkCreationFlight = flight;
    flight.then(
      () => {
        if (this.forkCreationFlight === flight) this.forkCreationFlight = null;
      },
      () => {
        if (this.forkCreationFlight === flight) this.forkCreationFlight = null;
      },
    );
    return flight;
  }

  private adoptForkSession(providerSessionId: string): void {
    this.forkApplied = true;
    const remainingProviderState = { ...this.providerState };
    delete remainingProviderState.forkSource;
    delete remainingProviderState.forkSourceSessionDirectory;
    this.providerState = remainingProviderState;
    this.providerStateDeletes.add('forkSource');
    this.providerStateDeletes.add('forkSourceSessionDirectory');
    this.captureProviderSession(providerSessionId, null);
    this.updateSnapshot(this.active ? 'executing' : 'idle');
    this.emitCurrentSnapshot();
  }

  /** Warns in the running turn that MCP servers failed to start; no turn means the settings view still shows it. */
  private emitMcpFailureNotice(names: readonly string[]): void {
    const active = this.active;
    if (!active) return;
    active.run.emit({
      level: 'warning',
      message: t('settings.kiro.loadedContext.mcpFailedNotice', { servers: names.join(', ') }),
      scope: this.nextScope(active),
      type: 'notice',
    });
  }

  private async joinForkCreation(): Promise<void> {
    const flight = this.forkCreationFlight;
    if (!flight) return;
    try {
      await flight;
    } catch {
      // A fork without a valid child identity leaves the original seed retryable.
    }
  }

  private shutdownNativeOwner(owner: KiroNativeOwner): Promise<void> {
    if (this.nativeOwner === owner) {
      this.nativeOwner = null;
      try {
        owner.notificationUnsubscribe();
      } catch {
        // Listener cleanup cannot prevent process shutdown.
      }
      try {
        owner.loadedContextUnsubscribe();
      } catch {
        // Listener cleanup cannot prevent process shutdown.
      }
      try {
        owner.modeUnsubscribe();
      } catch {
        // Listener cleanup cannot prevent process shutdown.
      }
      try {
        owner.modelsUnsubscribe();
      } catch {
        // Listener cleanup cannot prevent process shutdown.
      }
    }
    if (!owner.shutdownFlight) {
      owner.shutdownFlight = Promise.resolve().then(() => owner.native.shutdown());
    }
    return owner.shutdownFlight;
  }

  private isCurrentNativeOwner(owner: KiroNativeOwner): boolean {
    return !this.disposed
      && owner.generation === this.nativeGeneration
      && this.nativeOwner === owner;
  }

  private getNativeOwner(
    native: KiroExecutionNativeConnection,
  ): KiroNativeOwner {
    const owner = this.nativeOwner;
    if (!owner || owner.native !== native) {
      throw new Error('Kiro native connection ownership changed.');
    }
    return owner;
  }

  private isV3Conversation(): boolean {
    return parseKiroProviderState(this.providerState).engine === 'v3';
  }

  /** Stores the finished turn of a V3 conversation; a failed or cancelled turn (`gap`) blocks later rewinds past it. */
  private commitCheckpointTurn(userMessageId: string | undefined, gap: boolean): void {
    const recorder = this.checkpointRecorder;
    this.checkpointRecorder = null;
    const sessionId = this.providerSessionId;
    if (!recorder || !sessionId || this.nativeOwner?.engine !== 'v3') return;
    const turn = recorder.finish(userMessageId, gap);
    if (!turn) return;
    this.providerState = {
      ...this.providerState,
      checkpoints: appendKiroCheckpointTurn(
        parseKiroProviderState(this.providerState).checkpoints,
        sessionId,
        turn,
      ),
    };
  }

  /**
   * V3 restores the files Kiro wrote and cuts the conversation in one native call. Kirodian first
   * checks every such file against what Kiro last wrote, because the native call overwrites
   * unconditionally; any doubt stops the rewind before anything changes.
   */
  private async performV3Rewind(
    userMessageId: string,
    mode: ChatRewindMode,
    force: boolean,
  ): Promise<ChatRewindPreview> {
    if (mode !== 'code-and-conversation') {
      return { canRewind: false, error: t('chat.rewind.kiroConversationOnly') };
    }
    const state = parseKiroProviderState(this.providerState);
    const sessionId = this.providerSessionId;
    if (!sessionId || !state.sessionDirectory) {
      return { canRewind: false, error: t('chat.rewind.kiroNoRecord') };
    }
    const inspect = () => inspectKiroCheckpoints({
      records: parseKiroProviderState(this.providerState).checkpoints,
      sessionDirectory: state.sessionDirectory!,
      sessionId,
      userMessageId,
    });
    if (!force) {
      const verdict = await inspect();
      return verdict.ok
        ? { canRewind: true, filesChanged: verdict.files }
        : { canRewind: false, error: describeCheckpointVerdict(verdict) };
    }

    const native = await this.ensureNative();
    await this.ensureSession(native, undefined);
    if (!native.callExtension) {
      return { canRewind: false, error: t('chat.rewind.kiroRestoreFailed', { error: 'unsupported' }) };
    }
    // Check last, right before the call: the user may have edited a file while the dialog was open.
    const verdict = await inspect();
    if (!verdict.ok) return { canRewind: false, error: describeCheckpointVerdict(verdict) };
    let result: unknown;
    try {
      result = await native.callExtension(KIRO_CHECKPOINT_REVERT_METHOD, {
        messageId: userMessageId,
        sessionId,
      });
    } catch (error) {
      return {
        canRewind: false,
        error: t('chat.rewind.kiroRestoreFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      };
    }
    const reply = typeof result === 'object' && result !== null ? result as Record<string, unknown> : {};
    if (reply.success !== true) {
      return { canRewind: false, error: t('chat.rewind.kiroRestoreFailed', { error: typeof reply.error === 'string' ? reply.error : 'no confirmation' }) };
    }
    this.providerState = {
      ...this.providerState,
      checkpoints: truncateKiroCheckpointRecords(
        parseKiroProviderState(this.providerState).checkpoints!,
        userMessageId,
      ),
    };
    this.updateSnapshot('idle');
    return {
      canRewind: true,
      filesChanged: Array.isArray(reply.affectedFiles)
        ? reply.affectedFiles.filter((file): file is string => typeof file === 'string')
        : [],
    };
  }

  private async performRewind(
    assistantMessageId: string | undefined,
    mode: ChatRewindMode,
    force: boolean,
  ): Promise<ChatRewindPreview> {
    const state = parseKiroProviderState(this.providerState);
    if (!this.providerSessionId || !assistantMessageId || !state.sessionDirectory) {
      return { canRewind: false, error: 'Kiro rewind metadata is unavailable.' };
    }
    if (!this.options.resolvePromptIndex) {
      return { canRewind: false, error: 'Kiro prompt index resolution is unavailable.' };
    }
    const promptIndex = await this.options.resolvePromptIndex(
      state.sessionDirectory,
      this.providerSessionId,
      assistantMessageId,
    );
    if (promptIndex === null) {
      return { canRewind: false, error: 'The Kiro prompt could not be located.' };
    }
    const native = await this.ensureNative();
    await this.ensureSession(native, undefined);
    if (!native.rewind) return { canRewind: false, error: 'Kiro rewind is unavailable.' };
    const response = await native.rewind({
      force,
      mode: mode === 'code-and-conversation' ? 'all' : 'conversation_only',
      sessionId: this.providerSessionId,
      targetPromptIndex: promptIndex,
    });
    return {
      canRewind: response.success,
      ...(response.error ? { error: response.error } : {}),
      conflicts: response.conflicts,
      filesChanged: [...response.cleanFiles, ...response.revertedFiles],
    };
  }

  private captureProviderSession(
    providerSessionId: string,
    persistedSessionDirectory: string | null | undefined,
  ): void {
    this.providerSessionId = providerSessionId;
    const sessionDirectory = resolveKiroSessionDirectory(
      persistedSessionDirectory,
      providerSessionId,
      this.config.workingDirectory,
      {
        config: this.host.config,
        environmentText: this.host.environmentText,
        hostPlatform: process.platform,
        vaultPath: this.config.workingDirectory,
        // Kiro resolves its session roots from its own runtime env (KIRO_HOME).
        environment: buildKiroRuntimeEnv(this.host.environmentText, ''),
      },
    );
    // The engine that opened the session decides which engines can open it later.
    const engine = this.nativeOwner?.engine;
    this.providerState = {
      ...this.providerState,
      ...(engine ? { engine } : {}),
      ...(sessionDirectory ? { sessionDirectory } : {}),
    };
  }

  private setNativeConversationContextEstablished(established: boolean): void {
    this.nativeConversationContextEstablished = established;
    this.providerState = {
      ...this.providerState,
      nativeConversationContextEstablished: established,
    };
  }

  private async publishSessionModels(
    response: Pick<
      Awaited<ReturnType<KiroExecutionNativeConnection['newSession']>>,
      '_meta' | 'configOptions' | 'models'
    >,
    sourceContextKey: string,
  ): Promise<void> {
    const { currentModelId, models } = normalizeKiroSessionModelMetadata(response);
    if (models.length > 0) {
      await this.mergeModelMetadataBestEffort(
        models,
        currentModelId ?? undefined,
        sourceContextKey,
      );
    }
  }

  /**
   * Reconciles the agent modes advertised by a `session/new` or `session/load` response against
   * the CLI-prefetched catalog. The prefetch (see issue #2) is the selector's option source, so
   * this is a SUPPLEMENT: it refreshes the live `currentModeId` and appends any session-only mode,
   * but never replaces the prefetched list (and populates it only when no prefetch exists yet).
   * Best-effort: a snapshot with no modes, or no net change, leaves the prior snapshot untouched,
   * and persistence failures never disrupt the turn.
   */
  private publishSessionModes(
    response: Pick<
      Awaited<ReturnType<KiroExecutionNativeConnection['newSession']>>,
      'configOptions' | 'modes'
    >,
  ): void {
    const { currentModeId, modes } = normalizeKiroSessionModeMetadata(response);
    if (modes.length === 0) return;
    let changed = false;
    void this.host.updateConfig((config, selection) => {
      const before = getCurrentKiroAgentModesConfig(config, selection);
      const reconciled = reconcileKiroSessionAgentModesConfig(
        config,
        selection,
        { currentModeId, modes },
        this.v3State !== null,
      );
      changed = reconciled !== null
        && JSON.stringify(reconciled) !== JSON.stringify(before);
      return changed;
    }).then(() => {
      if (changed) this.host.notifyChatOptionsChanged();
    }).catch(() => {
      // Agent-mode publication is best-effort and cannot disrupt the session.
    });
  }

  private async publishModelUpdate(
    owner: KiroNativeOwner,
    state: ACPSessionModelState,
  ): Promise<void> {
    if (!this.isCurrentNativeOwner(owner)) return;
    const update = normalizeKiroModelUpdateMetadata(state);
    if (!update || !this.isCurrentNativeOwner(owner)) return;
    await this.mergeModelMetadataBestEffort(
      update.models,
      update.currentModelId ?? undefined,
      owner.modelContextKey,
    );
  }

  private async publishModelsFromConfig(
    options: readonly ACPSessionConfigOption[],
    owner: KiroNativeOwner,
  ): Promise<void> {
    if (!this.isCurrentNativeOwner(owner)) return;
    const modelOption = options.find(option => option.id === 'model' && option.type === 'select');
    if (!modelOption || modelOption.type !== 'select') return;
    const flat = modelOption.options.flatMap(option => (
      'options' in option ? option.options : [option]
    ));
    const models = normalizeKiroDiscoveredModels(flat.map(option => ({
      displayName: option.name,
      rawId: option.value,
      reasoningEfforts: [],
      supportsReasoning: false,
    })));
    if (models.length > 0) {
      await this.mergeModelMetadataBestEffort(
        models,
        modelOption.currentValue,
        owner.modelContextKey,
      );
    }
  }

  private async mergeModelMetadataBestEffort(
    models: KiroDiscoveredModel[],
    defaultModelId: string | undefined,
    sourceContextKey: string,
  ): Promise<void> {
    try {
      await this.options.modelCatalogCoordinator?.mergeLiveModels(
        models,
        defaultModelId,
        sourceContextKey,
      );
    } catch {
      // Catalog synchronization is best-effort and cannot disrupt execution.
    }
  }

  private nextScope(active: ActiveExecution): ProviderRequestedEventScope {
    return {
      executionId: active.run.executionId,
      kind: 'requested',
      sequence: ++active.sequence,
      sessionInstanceId: this.sessionInstanceId,
      turnId: active.run.turnId,
    };
  }

  private updateSnapshot(
    status: ProviderSessionStatus,
    invalidation?: Extract<ProviderSessionSnapshot, { status: 'invalidated' }>['invalidation'],
  ): void {
    this.snapshot = this.createSnapshot(status, invalidation);
  }

  private createSnapshot(
    status: ProviderSessionStatus,
    invalidation?: Extract<ProviderSessionSnapshot, { status: 'invalidated' }>['invalidation'],
  ): ProviderSessionSnapshot {
    const providerState = this.providerState;
    const base = {
      ...(this.providerSessionId ? { providerSessionId: this.providerSessionId } : {}),
      ...(Object.keys(providerState).length > 0 ? { providerState } : {}),
      ...(this.providerStateDeletes.size > 0
        ? { providerStateDeletes: [...this.providerStateDeletes] }
        : {}),
      providerId: this.providerId,
      revision: this.revision++,
    };
    return status === 'invalidated'
      ? { ...base, invalidation: invalidation!, status }
      : { ...base, status };
  }

  private emitCurrentSnapshot(): void {
    const active = this.active;
    if (active && !active.run.isTerminal) {
      active.run.emit({
        scope: this.nextScope(active),
        snapshot: this.snapshot,
        type: 'session_state_changed',
      });
      return;
    }
    const event: ProviderSessionEvent = {
      scope: {
        kind: 'session',
        sequence: this.snapshot.revision,
        sessionInstanceId: this.sessionInstanceId,
      },
      snapshot: this.snapshot,
      type: 'session_state_changed',
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Session listeners cannot interfere with native Kiro lifecycle.
      }
    }
  }

  private emitPermissionMode(permissionMode: string): void {
    const event: ProviderSessionEvent = {
      permissionMode,
      scope: {
        kind: 'session',
        sequence: this.revision,
        sessionInstanceId: this.sessionInstanceId,
      },
      snapshot: this.snapshot,
      type: 'permission_mode_changed',
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Session listeners cannot interfere with native Kiro lifecycle.
      }
    }
  }
}

class KiroExecutionCancellationError extends Error {
  constructor() {
    super('Kiro execution was cancelled.');
    this.name = 'KiroExecutionCancellationError';
  }
}

export function createKiroToolStreamAdapter(): ACPToolStreamAdapter {
  return new ACPToolStreamAdapter({
    normalizeToolInput(rawName, input) {
      return normalizeKiroToolCall({ rawInput: input, title: rawName }).input;
    },
    normalizeToolName(rawName) {
      return normalizeKiroToolName(rawName ?? 'tool');
    },
    normalizeToolResultDetails(rawName, input, rawOutput, rawInput) {
      const { answers } = normalizeKiroToolUseResult(
        rawName ?? 'tool',
        input,
        rawOutput,
        rawInput,
      );
      return answers ? normalizeToolResultDetails({ resolvedAnswers: answers }) : undefined;
    },
    buildToolProviderPayload(rawName, rawInput, rawOutput) {
      return buildKiroToolProviderPayload({
        rawName: rawName ?? 'tool',
        rawInput,
        rawOutput,
      });
    },
    resolveRawToolName(currentRawName, update) {
      return resolveKiroRawToolName(currentRawName, update);
    },
  });
}

function buildPromptBlocks(
  request: ProviderExecutionRequest,
  replayConversationHistory = false,
  attachInstructions = false,
): ACPContentBlock[] {
  const blocks: ACPContentBlock[] = [];
  let text = request.input
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
  const context = request.context;
  text = appendExecutionContext(text, context);
  if (replayConversationHistory && request.conversationHistory?.length) {
    const history = [...request.conversationHistory] as ChatMessage[];
    text = buildPromptWithHistoryContext(
      buildContextFromHistory(history),
      text,
      text,
      history,
    );
  }
  // Appended after the history composition so the history de-duplication keeps comparing
  // the user's own text and context tags.
  if (attachInstructions) text += buildInstructionsTail(request);
  if (text) blocks.push({ text, type: 'text' });
  for (const block of request.input) {
    if (block.type === 'image' && block.image.data) {
      blocks.push({
        data: block.image.data,
        mimeType: block.image.mediaType,
        type: 'image',
      });
    }
  }
  return blocks;
}

function buildSessionMeta(
  request: ProviderExecutionRequest | undefined,
  engine: KiroEngine,
  initialModeId: string | null = null,
): Record<string, unknown> {
  if (!request) return {};
  // V2 ignores `_meta.kiro`; the preset also has to be re-sent on every `session/load`.
  const kiroMeta = {
    ...(initialModeId ? { modeId: initialModeId } : {}),
    ...(engine === 'v3' && request.configuration.permissionMode === KIRO_ACCEPT_EDITS_MODE
      ? { policyPreset: ['edit-workspace'] }
      : {}),
  };
  const rawModel = request.configuration.model
    ? decodeKiroModelId(request.configuration.model)
    : null;
  return {
    ...(rawModel ? { modelId: rawModel } : {}),
    ...(Object.keys(kiroMeta).length > 0 ? { kiro: kiroMeta } : {}),
    yoloMode: request.configuration.permissionMode === 'yolo'
      || request.toolPolicy.kind === 'unrestricted',
  };
}

const KIRO_PASSIVE_TOOL_INSTRUCTION = [
  'Do not use any tools for this request.',
  'Answer only from information supplied directly in the prompt.',
].join(' ');

/**
 * kiro-cli ignores `_meta.systemPromptOverride` on V2 and V3, so the Obsidian instructions
 * (conventions, Custom Instructions, project paragraph, the passive no-tools rule) ride at the
 * end of the first prompt. The tag is stripped from displayed history by `promptContext`.
 * shortcut: sent on the first turn only, so a Custom Instructions change mid-conversation
 * reaches the next conversation, not the following turns.
 */
function buildInstructionsTail(request: ProviderExecutionRequest): string {
  const { systemInstructions } = request.configuration;
  const instructions = [
    systemInstructions.instructions.trim(),
    request.toolPolicy.kind === 'passive' ? KIRO_PASSIVE_TOOL_INSTRUCTION : '',
  ].filter(Boolean).join('\n\n');
  return instructions
    ? `\n\n<${KIRODIAN_INSTRUCTIONS_TAG}>\n${instructions}\n</${KIRODIAN_INSTRUCTIONS_TAG}>`
    : '';
}

// Kiro's ACP session exposes concrete mode ids (kiro_default, kiro_planner,
// kiro_guide, plus custom agents). Map Claudian's permission mode onto the real
// Kiro mode ids; sending an unknown id like 'default' makes Kiro reply with a
// JSON-RPC Internal error, so return null when there is no mapping. Upstream #1285
// removed the abstract plan/default `configuration.mode`, so resolution is driven
// purely by `permissionMode`. The `'plan' -> kiro_planner` branch is retained as
// the internal wiring for a future Kiro agent-mode selector (issue #2); the
// permission toggle itself is now two-valued (normal/yolo) and never yields 'plan'.
export function resolveKiroNativeMode(
  request: ProviderExecutionRequest,
): 'kiro_default' | 'kiro_planner' | null {
  const permissionMode = request.configuration.permissionMode;
  if (permissionMode === 'plan') return 'kiro_planner';
  if (permissionMode === 'normal' || permissionMode === 'yolo' || permissionMode === KIRO_ACCEPT_EDITS_MODE) {
    return 'kiro_default';
  }
  return null;
}

function isTurnCompleted(update: unknown): boolean {
  return Boolean(
    update
    && typeof update === 'object'
    && (
      (update as Record<string, unknown>).sessionUpdate === 'turn_completed'
      || (update as Record<string, unknown>).type === 'turn_completed'
    ),
  );
}

function mapStopReason(reason: string): 'completed' | 'max-tokens' | 'provider-ended' {
  if (reason === 'max_tokens' || reason === 'max-tokens') return 'max-tokens';
  return reason === 'end_turn' || reason === 'completed' ? 'completed' : 'provider-ended';
}

const MAX_ERROR_DETAILS_LENGTH = 4000;

/** Serializes a JSON-RPC error response (code, message, data) for display; undefined when it carries no data. */
export function describeErrorResponse(error: unknown): string | undefined {
  if (!(error instanceof JSONRPCErrorResponse) || error.data === undefined || error.data === null) return undefined;
  try {
    const text = JSON.stringify({ code: error.code, message: error.message, data: error.data }, null, 2);
    return text.length > MAX_ERROR_DETAILS_LENGTH ? `${text.slice(0, MAX_ERROR_DETAILS_LENGTH)}…` : text;
  } catch {
    return undefined;
  }
}

/**
 * Reads the V3 message id of a main-agent reply chunk. The same id comes back as
 * `_meta.kiro.messageId` when the session is replayed, and `session/fork` accepts it. A
 * subagent's chunk carries `agentSubtaskId` and belongs to its tool call.
 */
function readKiroReplyMessageId(update: ACPSessionNotification['update']): string | undefined {
  if (update.sessionUpdate !== 'agent_message_chunk') return undefined;
  const meta = (update as { _meta?: { kiro?: Record<string, unknown> } })._meta?.kiro;
  if (!meta || typeof meta.agentSubtaskId === 'string') return undefined;
  return typeof meta.replayId === 'string' && meta.replayId ? meta.replayId : undefined;
}

/**
 * True when kiro-cli rejected a request because nobody is logged in. Both engines answer
 * `session/new` and `session/prompt` with JSON-RPC code -32000 and a message starting with
 * "Authentication required. Not logged in." (kiro-cli 3.10.2, empty HOME).
 * shortcut: matches the message text, since the error carries no `data`; revisit if kiro-cli adds a code.
 */
export function isLoginRequiredError(error: unknown): boolean {
  return error instanceof JSONRPCErrorResponse
    && error.code === -32000
    && /^authentication required\b/i.test(error.message);
}

function classifyError(
  error: unknown,
): 'authentication' | 'configuration' | 'provider-session-missing' | 'transport' | 'unknown' {
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  if (message.includes('auth')) return 'authentication';
  if (message.includes('session') && (message.includes('missing') || message.includes('not found'))) {
    return 'provider-session-missing';
  }
  if (message.includes('config') || message.includes('model')) return 'configuration';
  if (message.includes('transport') || message.includes('closed')) return 'transport';
  return 'unknown';
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

const MAX_REWIND_CONFLICT_PATHS = 5;

function describeCheckpointVerdict(verdict: Exclude<KiroCheckpointVerdict, { ok: true }>): string {
  if (verdict.reason === 'no-record') return t('chat.rewind.kiroNoRecord');
  if (verdict.reason === 'unverifiable') return t('chat.rewind.kiroUnverifiable');
  const shown = verdict.paths.slice(0, MAX_REWIND_CONFLICT_PATHS).map(path => `- ${path}`);
  if (verdict.paths.length > shown.length) shown.push(`- +${verdict.paths.length - shown.length} more`);
  return t('chat.rewind.kiroConflicts', { count: verdict.paths.length, files: shown.join('\n') });
}
