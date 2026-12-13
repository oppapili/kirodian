import type { ProviderRuntimeHost } from '../../../core/providers/ProviderRuntimeHost';
import type { ProviderTransitionOwnerContext } from '../../../core/providers/types';
import {
  decodeKiroConfig,
  getCurrentKiroAgentModesConfig,
  type KiroAgentModeSnapshot,
  updateCurrentKiroAgentModesConfig,
} from '../config';
import {
  type KiroAgentCatalogServiceLike,
  toKiroAgentModes,
} from './KiroAgentCatalogService';

export interface KiroAgentCatalogRefreshResult {
  changed: boolean;
  kind: 'completed' | 'skipped';
}

/**
 * Coordinates the CLI-prefetched agent catalog: runs `KiroAgentCatalogService` discovery,
 * persists the resulting agent modes host-scoped (the same `agentModesByHost` slot the live
 * session snapshot writes), and fires `notifyProviderChatOptionsChanged` so the toolbar's
 * Agent selector renders immediately — before the first prompt establishes a session.
 *
 * Best-effort throughout: while the provider is disabled or discovery yields no agents the
 * prior snapshot is left untouched, and no failure here disrupts a session. In-flight
 * refreshes are de-duplicated so concurrent startup and settings-tab triggers share one run.
 */
export class KiroAgentCatalogCoordinator {
  private disposed = false;
  private inFlight: Promise<KiroAgentCatalogRefreshResult> | null = null;

  constructor(
    private readonly host: ProviderRuntimeHost,
    private readonly service: KiroAgentCatalogServiceLike,
  ) {}

  getCachedAgentModes(): KiroAgentModeSnapshot | null {
    return getCurrentKiroAgentModesConfig(this.host.config, this.host.selection);
  }

  refresh(
    context?: ProviderTransitionOwnerContext,
  ): Promise<KiroAgentCatalogRefreshResult> {
    const settings = decodeKiroConfig(this.host.config, this.host.selection);
    // `agent list` reports V2 agent ids; a V3 session advertises its own modes (`vibe`, `plan`),
    // and a refresh would overwrite them with ids V3 does not know.
    if (this.disposed || !settings.enabled || settings.acpEngine === 'v3') {
      return Promise.resolve({ changed: false, kind: 'skipped' });
    }
    if (this.inFlight) {
      return this.inFlight;
    }
    const flight = this.runRefresh(context).finally(() => {
      if (this.inFlight === flight) {
        this.inFlight = null;
      }
    });
    this.inFlight = flight;
    return flight;
  }

  dispose(): void {
    this.disposed = true;
  }

  private async runRefresh(
    context?: ProviderTransitionOwnerContext,
  ): Promise<KiroAgentCatalogRefreshResult> {
    const discovery = await this.service.discoverCatalog(undefined, context);
    if (this.disposed || discovery.kind === 'skipped') {
      return { changed: false, kind: discovery.kind };
    }
    const modes = toKiroAgentModes(discovery.agents);
    if (modes.length === 0) {
      return { changed: false, kind: 'completed' };
    }
    const changed = await this.persist({
      currentModeId: discovery.currentAgentId,
      directories: discovery.directories,
      modes,
    });
    if (changed) {
      this.host.notifyChatOptionsChanged();
    }
    return { changed, kind: 'completed' };
  }

  private async persist(snapshot: KiroAgentModeSnapshot): Promise<boolean> {
    let changed = false;
    await this.host.updateConfig((config, selection) => {
      if (this.disposed) {
        return false;
      }
      const previous = getCurrentKiroAgentModesConfig(config, selection);
      changed = !sameSnapshot(previous, snapshot);
      if (changed) {
        updateCurrentKiroAgentModesConfig(config, selection, snapshot);
      }
      return changed;
    });
    return changed;
  }
}

function sameSnapshot(
  left: KiroAgentModeSnapshot | null,
  right: KiroAgentModeSnapshot,
): boolean {
  return left !== null
    && JSON.stringify({
      currentModeId: left.currentModeId,
      directories: left.directories ?? null,
      modes: left.modes,
    })
      === JSON.stringify({
        currentModeId: right.currentModeId,
        directories: right.directories ?? null,
        modes: right.modes,
      });
}
