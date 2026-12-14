import type {
  ProviderExecutionBackend,
  ProviderExecutionSession,
  ProviderSessionConfig,
} from '../../../core/execution';
import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { SlashCommand } from '../../../core/types';
import type {
  ACPDeleteSessionRequest,
  ACPDeleteSessionResponse,
  ACPForkSessionRequest,
  ACPForkSessionResponse,
  ACPInitializeResponse,
  ACPListSessionsRequest,
  ACPListSessionsResponse,
  ACPLoadSessionRequest,
  ACPLoadSessionResponse,
  ACPNewSessionRequest,
  ACPNewSessionResponse,
  ACPPromptRequest,
  ACPPromptResponse,
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
  ACPSessionModelState,
  ACPSessionNotification,
  ACPSetSessionConfigOptionRequest,
  ACPSetSessionConfigOptionResponse,
  ACPSetSessionModelRequest,
  ACPSetSessionModelResponse,
  ACPSetSessionModeRequest,
} from '../../acp';
import { loadKiroPromptIndexAfterAssistant } from '../history/KiroHistoryStore';
import type { KiroLoadedContextEvent, KiroLoadedContextStore } from '../runtime/KiroLoadedContext';
import type { KiroModelCatalogCoordinator } from '../runtime/KiroModelCatalogCoordinator';
import { KiroExecutionNativeConnectionImpl } from './KiroExecutionNativeConnection';
import { KiroExecutionSession } from './KiroExecutionSession';

export interface KiroExecutionNativeConnection {
  cancel(sessionId: string): void;
  /** Calls a vendor extension method (`_kiro/*`) with no timeout; absent on connections that cannot. */
  callExtension?(method: string, params: unknown): Promise<unknown>;
  flush?(): Promise<void>;
  /** V3 `session/fork`; the child keeps the turns up to the one holding `_meta.kiro.messageId`. */
  forkSession?(request: ACPForkSessionRequest): Promise<ACPForkSessionResponse>;
  /** V3 `session/list`; lists the native sessions of every working directory when `cwd` is omitted. */
  listSessions?(request: ACPListSessionsRequest): Promise<ACPListSessionsResponse>;
  /** V3 `session/delete`; removes one native session from the CLI's store. */
  deleteSession?(request: ACPDeleteSessionRequest): Promise<ACPDeleteSessionResponse>;
  /** Resolves with the `initialize` response when the connection exposes it. */
  initialize(): Promise<ACPInitializeResponse | void>;
  isAlive?(): boolean;
  interject?(request: {
    content: ACPPromptRequest['prompt'];
    interjectionId: string;
    sessionId: string;
    text: string;
  }, signal?: AbortSignal): Promise<void>;
  loadSession(request: ACPLoadSessionRequest): Promise<ACPLoadSessionResponse>;
  listCommands(cwd: string, signal?: AbortSignal): Promise<SlashCommand[]>;
  newSession(request: ACPNewSessionRequest): Promise<ACPNewSessionResponse>;
  onNotification(
    listener: (
      notification: ACPSessionNotification,
      source: 'extension' | 'standard',
    ) => void,
  ): () => void;
  /** V3 only: reports each `_kiro/*` loaded-context snapshot (MCP, steering, skills). */
  onLoadedContext?(listener: (event: KiroLoadedContextEvent) => void): () => void;
  onModeChanged?(listener: (mode: 'normal' | 'yolo') => void): () => void;
  onModelsChanged?(listener: (models: ACPSessionModelState) => void): () => void;
  prompt(request: ACPPromptRequest): Promise<ACPPromptResponse>;
  rewind?(request: {
    force: boolean;
    mode: 'all' | 'conversation_only' | 'files_only';
    sessionId: string;
    targetPromptIndex: number;
  }): Promise<{
    cleanFiles: string[];
    conflicts: Array<{ conflictType: string; path: string }>;
    error: string | null;
    revertedFiles: string[];
    success: boolean;
  }>;
  setConfigOption(
    request: ACPSetSessionConfigOptionRequest,
  ): Promise<ACPSetSessionConfigOptionResponse>;
  setMode(request: ACPSetSessionModeRequest): Promise<unknown>;
  setModel(request: ACPSetSessionModelRequest): Promise<ACPSetSessionModelResponse>;
  shutdown(): Promise<void>;
}

export interface KiroExecutionNativeCreateOptions {
  /** Arguments of the `kiro-cli` launch, starting with the `acp` subcommand. */
  readonly args: readonly string[];
  readonly command: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly requestPermission: (
    request: ACPRequestPermissionRequest,
    signal?: AbortSignal,
  ) => Promise<ACPRequestPermissionResponse>;
  readonly requestExtension: (
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  readonly version: string;
}

export interface KiroExecutionNativeFactory {
  create(options: KiroExecutionNativeCreateOptions): KiroExecutionNativeConnection;
}

export interface KiroExecutionBackendOptions {
  readonly loadedContextStore?: KiroLoadedContextStore;
  readonly modelCatalogCoordinator?: Pick<KiroModelCatalogCoordinator, 'mergeLiveModels'>;
  readonly nativeFactory?: KiroExecutionNativeFactory;
  readonly resolvePromptIndex?: (
    sessionDirectory: string,
    providerSessionId: string,
    assistantMessageId: string,
  ) => Promise<number | null>;
}

export class KiroExecutionBackend implements ProviderExecutionBackend {
  readonly providerId = 'kiro' as const;
  private readonly nativeFactory: KiroExecutionNativeFactory;

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly options: KiroExecutionBackendOptions = {},
  ) {
    this.nativeFactory = options.nativeFactory ?? {
      create: nativeOptions => new KiroExecutionNativeConnectionImpl(nativeOptions),
    };
  }

  createSession(config: ProviderSessionConfig): ProviderExecutionSession {
    return new KiroExecutionSession(this.host, config, {
      loadedContextStore: this.options.loadedContextStore,
      modelCatalogCoordinator: this.options.modelCatalogCoordinator,
      nativeFactory: this.nativeFactory,
      resolvePromptIndex: this.options.resolvePromptIndex
        ?? ((directory, providerSessionId, assistantId) => loadKiroPromptIndexAfterAssistant(
          directory,
          providerSessionId,
          assistantId,
        )),
    });
  }
}
