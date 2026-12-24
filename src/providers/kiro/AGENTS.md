# Kiro Provider

`src/providers/kiro/` adapts Kiro CLI (`kiro-cli`) through Agent Client Protocol
over a `kiro-cli acp` subprocess (JSON-RPC on stdio). It reuses the shared ACP
transport in `src/providers/acp/` and keeps Kiro-specific policy here.

## Dependency Boundary

- Standard ACP transport and interaction mechanics may be shared. Kiro's
  `_kiro.dev/*` extensions, launch policy, model/agent semantics, tool
  normalization, session metadata, and history interpretation stay Kiro-owned.
- Do not add a generic ACP runtime superclass. Share protocol primitives while
  keeping provider policy and lifecycle explicit.
- Kiro does NOT implement xAI's `x.ai/*` fork, rewind, or interject extensions.
  `KIRO_PROVIDER_CAPABILITIES` sets `supportsFork`/`supportsRewind`/
  `supportsTurnSteer` to false; it supports `reasoningControl: 'effort'`, image
  attachments, native history, and provider commands. A conversation whose
  `providerState.engine` is `v3` gets `supportsFork` through
  `getKiroConversationCapabilities` (V3 `session/fork`, #119); the static value
  stays false, so `/side` and V2 conversations are unchanged.

## Ownership

| Area | Owns |
| --- | --- |
| `execution/` | process/session binding, native connection, interaction routing, snapshots, recovery, agent-mode/model metadata reconciliation |
| `runtime/` | CLI resolution, `_kiro.dev/*` notification normalization, model-catalog + agent-catalog discovery/coordination, agent model lock, environment construction, cancel delivery |
| `history/` | native-history discovery and replay projection — both the legacy v1 (`<encoded-cwd>/<sessionId>/updates.jsonl`) and the v2 flat layout (`<root>/cli/<sessionId>.jsonl`) |
| `commands/` and `app/` | slash-command + skill catalog, command metadata probe, workspace services |
| `normalization/` | tool-call, subagent, and lifecycle-tool-name normalization |
| `ui/` | chat UI config and the settings tab |
| `types.ts` and `settings.ts` | typed `KiroProviderState` and provider settings |

- Provider-owned conversation data stays behind `parseKiroProviderState` /
  `buildPersistedKiroProviderState` helpers; feature code must not inspect it.

## Protocol and Session Rules

- Launch `kiro-cli acp --agent-engine <v2|v3>` from the `acpEngine` setting (default `v3`, #153; a stored `v2` is kept, #118), so a
  user-level `acp.agentEngine` never decides the engine. V3 rejects `--agent`, `--model`, `--effort` and
  the trust flags: add none. The flag exists from kiro-cli 2.36; `resolveKiroACPLaunch` omits it for older
  CLIs (a V3 request then warns) and adds it when the version cannot be read. After `initialize`, the
  engine is read from `agentCapabilities._meta.kiro` (V3 only) and a mismatch with the setting fails the
  startup (`resolveKiroInitializedEngine`). While V3 is selected the `agent list` prefetch is skipped,
  because it reports V2 ids that would overwrite the V3 modes. V3 conversations are restored by
  `createKiroReplayLoader` (a short-lived V3 process running `session/load`), never from files.
- When a session response advertises a `configOptions` entry `autopilot` (V3,
  default `on`, which suppresses `session/request_permission`), send
  `session/set_config_option autopilot=off` before any turn and fail the turn if
  that fails (`KiroApproval.ts`). Detect by the advertised option, never by engine
  version; V2 has none and sends nothing. YOLO auto-approves client-side by
  choosing the `allow_once` kind only. V3 requests (`_meta.kiro`) show each persistent
  option once per scope listed in `_meta.kiro.consent.scopes` (narrowest first, exact
  `consent.resource`, no wildcard) and reply with the agent's own option id plus
  `_meta.kiro.consent` (`KiroApprovalConsent.ts`); with no usable consent they show one-time
  options only. The approval prompt shows the file and change from `rawInput` / `diff` content
  remembered per tool call (`KiroApprovalDiff.ts`). Kirodian never reads or writes the rules
  kiro-cli stores (#120).
- For a V3 session (the engine that answered `initialize`, or a response advertising a
  `configOptions` entry `model`), apply
  model, effort and mode through `session/set_config_option` / `session/set_mode`
  (`KiroSessionConfigOptions.ts`), never `session/set_model`, which V3 rejects. When the response lists no
  `model` option the model is not sent and a notice says so.
  `effortLevel` appears only after a model that supports it is selected, so it is
  read from that response and only a listed value is sent. V2 sends `set_model` as
  before. V3 silently ignores unknown mode ids, so a mode is sent only when the
  session's `modes.availableModes` lists it, after mapping `kiro_default` to `vibe`
  and `kiro_planner` to `plan`; otherwise a warning notice is emitted. V3 session
  modes replace the `agent list` ids in the selector (#115).
- Session compact and export are V3 extension methods (`_kiro/session/compact`, `_kiro/session/export`),
  offered only when `initialize` lists them in `agentCapabilities._meta.kiro.extensionMethods` and the
  native session is loaded and idle (`KiroSessionActions.ts`). Both take `{ sessionId }`; compact answers
  `{ success }` and the new usage arrives as a `context_usage` frame during the call (the idle session
  handler drops it, so `compactSession` captures it). Export answers `{ success, filePath }`, a zip in a
  `kiro-exports-*` temp directory that the artifact's `discard` removes after the caller saved it.
  `_kiro/session/context` answers `null` and only pushes the same frame, so it is not called.
- V3 `session/new` gets `_meta.kiro.modeId` (#162) only when the mode, mapped to its V3 id,
  is in the persisted `currentAgentModes` (`pickKiroV3InitialModeId`), because V3 turns an
  unknown id into `vibe` silently. Never send `modelId` (an unknown one fails the first
  prompt) or `effortLevel` (dropped right after startup) there, and never on `session/load`
  (ignored) or V2.
- V3 fork (#119): send `session/fork` only when `initialize` advertised
  `sessionCapabilities.fork` with `_meta.kiro.messageId`
  (`advertisesKiroForkByMessageId`), with `_meta.kiro.messageId` set to the
  reply to resume at. The child keeps the whole turn that holds that id, so a
  user id, a reply id and a `turn-end` id of one turn give the same child.
  The reply id is `_meta.kiro.replayId` on a live `agent_message_chunk` (sent on
  `turn_completed.nativeAssistantId`) and `_meta.kiro.messageId` in a replay
  (`KiroReplayCollector`); a subagent chunk (`agentSubtaskId`) never counts.
  The fork is created lazily on the first prompt of the child conversation
  (`forkSource` in `providerState`, which also copies the parent's `engine`),
  then the child is opened with `session/load`. A V3 parent under a V2 launch
  fails through `assertKiroSessionOpenable`; an empty parent
  ("No effective messages to fork from") is reported with a translated message.
- V3 rewind (#190): `_kiro/checkpoint/revertMultiple { sessionId, messageId }` (unpublished, not in
  `extensionMethods`, checked on 3.13.0) restores the files Kiro's built-in file tools wrote from that user
  message on, deletes files it created, and tombstones the conversation, unconditionally: a file you edited
  is overwritten. So `performV3Rewind` first runs `inspectKiroCheckpoints` and stops on any doubt (file
  differs from the `modified` snapshot of Kiro's last write, unreadable file or snapshot, no record,
  unverifiable turn); there is no override. The record is `providerState.checkpoints` (one entry per
  finished turn, keyed by the native user message id from the prompt response, taken from completed
  `tool_call_update` `_meta.kiro.checkpoint`), rebuilt only from live turns, never from session files; the
  snapshot files under `<sessionDirectory>/snapshots/` are read, never written. A cancelled or failed turn
  records an unverifiable gap. Shell and MCP changes are not tracked. V2 and the static capabilities stay off;
  `supportsConversationOnlyRewind: false` hides the conversation-only action.
- V3 session list/delete (#122): send `session/list` and `session/delete` only when
  `initialize` advertised both `sessionCapabilities.list` and `.delete`
  (`advertisesKiroSessionListAndDelete`), over a short-lived V3 process
  (`KiroNativeSessions`). Delete only an id the application has saved for a
  conversation: `deleteOwned` checks it right before the request. `session/delete` removes
  the V3 session folder only, and returns `{}` for an id it does not know (a V2 id is a
  silent no-op), so never offer it for V2 sessions (3.10.2).
- V3 permission rules (#189): `_kiro/permissions/list` is not in `extensionMethods` (unpublished,
  seen on 3.13.0), needs a `sessionId` and answers for that session only. Call it only after
  `session/list` shows the id, because `session/load` of an unknown id creates an empty session
  (3.13.0). The settings list is read-only; Kirodian never reads or writes `permissions.yaml`.
- Recognize subagent spawns by `_meta.kiro` (V2 `toolName: "subagent"`, V3
  `kind: "agent-subtask"`), never by `title`, which varies per call.
- Kiro streams session updates over standard ACP `session/update` (no `x.ai/*`
  envelope). The only Kiro-specific notification consumed is the command/skill
  catalog pushed as `_kiro.dev/commands/available` AFTER a session is created.
- Command/skill metadata is only pushed post-`session/new`; there is no
  synchronous list RPC. The metadata probe must open a session and wait for the
  first `commands/available` push before returning.
- `commands/available` carries `commands` (built-in slash commands) AND
  `prompts`. Prompts with `serverName: "skill:config"`
  (`KIRO_SKILL_PROMPT_SERVER_NAME`) are user Agent Skills — surface them with a
  `$` display prefix and a `/` insert prefix (invoked on the wire as
  `/<skillname>`). Prompts from MCP servers (other serverName) are not skills.
- Preserve `Conversation.sessionId` and provider state across prompt, CLI-path,
  and environment changes. Recycle the process and `session/load` the same
  native session; never silently fall back to `session/new` when a saved id
  exists.
- `providerState.engine` records the engine that created a session (`v2` or
  `v3`; missing means `v2`). `loadProviderSession` refuses a `v3` session when
  the launch is `v2` (V2 cannot open V3 sessions) instead of falling back to
  `session/new`. A `v3` session is never read from files: its conversation comes
  from the `_meta.kiro.replay: true` frames of `session/load`
  (`KiroReplayCollector`, registered before the request is sent). The replay
  loader is not wired yet; it needs the V3 launch (#118).
- Native history lives under `~/.kiro/sessions/`. Resolve the v2 layout
  (`cli/<sessionId>.jsonl`, cwd recorded in the sibling `<sessionId>.json`)
  first, then fall back to the v1 directory layout. Read-only.
- Send image attachments as ACP image content blocks and rehydrate persisted
  native blocks.
- Agent modes come from `session/new`/`session/load` and config-option updates:
  built-in agents (`kiro_default`, `kiro_planner`, …) plus custom agents. A
  custom agent's `model` field (including `"auto"`) overrides the UI model
  selection — surface that lock in the UI rather than letting the selection
  appear effective.

## Models and Settings

- Model selections are `kiro/<raw-id>` (`KIRO_MODEL_PREFIX`) in Claudian and raw
  ids on the ACP wire; `encodeKiroModelId`/`decodeKiroModelId` convert.
- Catalog snapshots contain only normalized non-secret metadata.
- Reasoning effort is exposed per the agent's advertised metadata; never create
  a session solely for discovery.
- Any change to Kiro environment text or resolved CLI-path fingerprint reloads
  provider processes while preserving native conversation identifiers.

## Repository Instructions vs Runtime Instructions

- This `AGENTS.md` is a repository developer guide for contributors editing
  Claudian's Kiro adapter.
- Vault/runtime steering and `AGENTS.md` files belong to the user and are
  discovered natively by Kiro CLI.
- Claudian must never create, import, append, suppress, rewrite, or explicitly
  inject vault/runtime instruction files.

## Evidence and Fixtures

- Provider behavior not established by standard ACP must be backed by sanitized
  Kiro protocol evidence (e.g. a captured `_kiro.dev/commands/available`
  payload, a v2 `updates`/`cli/*.jsonl` sample).
- Put raw captures and throwaway scripts in `.context/`. Never commit
  credentials, private prompts, absolute personal paths, or raw user
  configuration.
