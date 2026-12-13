import { ContextUsageMeter } from '@/features/chat/composer/toolbar/ContextUsageMeter';
import { CreditUsageIndicator } from '@/features/chat/composer/toolbar/CreditUsageIndicator';
import { ModeSelector } from '@/features/chat/composer/toolbar/ModeSelector';
import { PermissionToggle } from '@/features/chat/composer/toolbar/PermissionToggle';
import { ServiceTierToggle } from '@/features/chat/composer/toolbar/ServiceTierToggle';
import type { ToolbarCallbacks } from '@/features/chat/composer/toolbar/types';
import { EffortSelector } from '@/shared/toolbar/EffortSelector';
import { ModelSelector } from '@/shared/toolbar/ModelSelector';
import { ToolbarMenuGroup, type ToolbarMenus } from '@/shared/toolbar/ToolbarMenu';

export function createInputToolbar(
  parentEl: HTMLElement,
  callbacks: ToolbarCallbacks,
): {
  modelSelector: ModelSelector;
  modeSelector: ModeSelector;
  effortSelector: EffortSelector;
  contextUsageMeter: ContextUsageMeter;
  creditUsageIndicator: CreditUsageIndicator;
  menus: ToolbarMenus;
  permissionToggle: PermissionToggle;
  serviceTierToggle: ServiceTierToggle;
} {
  const menuGroup = new ToolbarMenuGroup();
  const modelSelector = new ModelSelector(parentEl, callbacks, menuGroup);
  // The read-only context gauge sits right after the model picker.
  const contextUsageMeter = new ContextUsageMeter(parentEl);
  const creditUsageIndicator = new CreditUsageIndicator(parentEl);
  const effortSelector = new EffortSelector(modelSelector, callbacks);
  const serviceTierToggle = new ServiceTierToggle(modelSelector, callbacks);
  const modeSelector = new ModeSelector(parentEl, callbacks, menuGroup);
  // Permission is the last control; CSS pushes it to the toolbar's far end.
  const permissionToggle = new PermissionToggle(parentEl, callbacks, menuGroup);

  return {
    modelSelector,
    modeSelector,
    effortSelector,
    serviceTierToggle,
    contextUsageMeter,
    creditUsageIndicator,
    menus: menuGroup,
    permissionToggle,
  };
}
