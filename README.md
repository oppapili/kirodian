# Kirodian

<p>
  <img src="https://img.shields.io/github/stars/oppapili/kirodian" alt="GitHub stars" vspace="10">
  <img src="https://img.shields.io/github/v/release/oppapili/kirodian" alt="GitHub release" vspace="10">
  <img src="https://img.shields.io/github/license/oppapili/kirodian" alt="License" vspace="10">
  <br clear="both">
</p>

![Preview](assets/Preview.png)

Kirodian is an Obsidian plugin for integrating Kiro CLI into your vault as an AI coding agent. Based on [Claudian](https://github.com/YishenTu/claudian), Kirodian adapts its Obsidian-native AI agent experience for Kiro CLI.

Kirodian is developed and released independently of Claudian, with its own release cycle and versioning.

## Versioning

Kirodian uses its own Semantic Versioning ([SemVer](https://semver.org/)) scheme. The Claudian version that Kirodian has adopted is recorded in the `claudianVersion` field of `package.json` and in each release's notes. This README does not repeat the number, so it cannot go stale when Kirodian follows a new Claudian release.

## Features & Usage

Open the chat sidebar from the ribbon icon or command palette. Select text and use the keyboard shortcut for inline editing. Powered by Kiro CLI, the agent can read, write, edit, and search files in your vault through natural conversation.

**Inline Edit** — Select text or place the cursor where you want to make a change, then use the keyboard shortcut to edit directly in your notes with a word-level diff preview.

**Zen Mode** — When you collapse the sidebar containing Kirodian, the chat moves to a [compact composer](assets/zen-mode-collapsed.png) at the bottom of your note. A one-line activity preview keeps you informed, and [the full conversation is always one click away](assets/zen-mode-expanded.png).

**Slash Commands & Skills** — Type `/` or `$` for reusable prompt templates or Skills from user-level and vault-level scopes.

**@mention** — Type `@` to reference vault files and folders. Chat sessions are not offered, because Kiro cannot read another session's content.

**Side Chat (`/side` or `/btw`)** — Explore a separate, temporary conversation with follow-up questions and tool access without changing the main conversation.

**MCP Servers** — Connect external tools through Kiro CLI's MCP configuration.

**Tabs & Session Management** — Use multiple tabs in [single-pane mode](assets/main-chat-single-pane.png) or a persistent session manager alongside the chat in [dual-pane mode](assets/main-chat-dual-pane.png).

### Context sent with your message

Kirodian adds context from Obsidian to your message. Each item shows as a chip near the composer.

- **Selected text:** text you select in a note is appended to the message as `<editor_selection path="..." lines="a-b">`, with the note path, the line range and the selected text. It works in edit mode and in reading mode. Other file views (such as a text viewer) use the on-screen selection too. In reading mode and in those views the `lines` range may be left out, because the rendered text cannot always be mapped to a source line. Only the selection is sent. A cursor position with nothing selected is not sent. The chip goes away when you clear the selection in the note.
- **Selected Canvas nodes:** nodes you select in a Canvas are appended as `<canvas_selection path="board.canvas">` with the node IDs only. The text of the nodes is not sent. Kirodian reads the selection through an Obsidian internal API (`canvas.selection`), which is not part of Obsidian's public API. An Obsidian update can break it.
- **Selected text in a browser view:** text you select in a browser-like view is appended as `<browser_selection source="browser:https://example.com" title="..." url="...">` with the selected text. A view counts as browser-like when its view type contains `surfing`, `browser` or `webview`, or when the view holds an `iframe` or `webview` element. The view must be the most recently active pane. Kirodian reads the selection from the page, from same-origin iframes, or from webviews. Text in a cross-origin iframe is skipped. `title` and `url` are sent only when Kirodian can read them from the view, and `source` falls back to `browser:<view type>` without a URL. Kirodian reads the view's URL from properties that are not part of Obsidian's public API, and it runs a script in the webview to read the selection. An Obsidian or plugin update can break it. The chip goes away when you clear the selection.
- **Open note (Linked content):** in a new conversation, the open `.md` note is linked automatically. Only its path is sent (`<linked_content path="..." />`), not its text. While the conversation has no message yet, the link follows the note you open. You can pick another file or folder from the welcome screen or the chip, or remove it with the chip's remove button. After the first message, the link is fixed for that conversation.
- **Excluded tags:** Kirodian does not send a note that has a tag listed in **Settings -> Kirodian -> Excluded tags** as context. Kirodian checks the `tags` property in the frontmatter and `#tag` in the note body. It ignores case and a leading `#`. A nested tag such as `#a/b` matches only the whole tag `a/b`, and the frontmatter property `tag` (singular) is not read. When this setting has any tag, a note whose metadata is not loaded yet counts as excluded.
  - **What is stopped:** the automatic link of the open note; a file you pick for Linked content (the note is not added and a notice is shown); selected text in a note with an excluded tag (no chip appears and nothing is sent); a message that names such a note with `@path` or `[[wikilink]]` (the message is not sent, a notice is shown, and the draft stays so you can remove the mention); a dropped file that is such a note (no mention is inserted, and a notice is shown); Inline Edit on such a note, and Inline Edit `@` mentions of such notes; the paths listed by Backlink context (such notes are left out of the list without a notice); and Canvas nodes. For Canvas, Kirodian reads the saved `.canvas` file: a file node is dropped when its note has an excluded tag, and a text node is dropped when its text contains an excluded `#tag`. The chip shows how many nodes were left out. Nodes that are not in the saved file yet, and a canvas that cannot be read, are dropped.
  - **What is not stopped:** the agent reading a file by itself. Kiro CLI does that, and Kirodian cannot see or block it, so the agent can still open a tagged note. Browser selections are not notes and are not checked. A folder you link, or a folder you drop, is not checked for the notes inside it. Excluded tags is not a way to protect a note from the agent.
- **Backlink context:** off by default. Turn it on in **Settings -> Kirodian -> Backlink context**. When the Linked content is a `.md` note, Kirodian adds `<backlink_context path="...">` after `<linked_content>`, with `<backlinks count="N">` (notes that link to it) and `<outgoing_links count="N">` (notes it links to). Only paths are sent, not note text. It uses Obsidian's resolved links, so links that point to a missing note are left out, and a link from the note to itself is skipped. Paths are sorted. Each list shows at most **Backlink context limit** paths (default 20, range 1 to 100); `count` is the total, so a list with fewer entries than `count` was cut. Nothing is added for a folder, a file that is not a `.md` note, or a note with no links. The links are read when you send the message. **Excluded tags applies to this list**: a note with an excluded tag is left out silently, and `count` is the number after that filter. A note whose metadata is not loaded yet counts as excluded.
- **Context list:** the **Context (N)** button at the right of the row under the input box lists what the next message carries. Each line shows the kind, the path and an approximate size, and a remove button when the item can be dropped. The kinds are the open note, Backlink context, `@path` references, selected text, a browser selection, selected Canvas nodes and images. Sizes are in characters (selected text), bytes (a note file or an image), nodes (Canvas) and links (Backlink context). The size of a note is the size of its file: only the path is sent, and the agent reads the file itself. `@path` references are taken from the text in the input box, and only `@path` of a file in the vault is listed (wikilinks are not). The open note and Backlink context are listed only until the first message is sent, because the link is fixed after it. Context left out by Excluded tags is not listed. The list shows summaries only, not the text that is sent. Backlink context and `@path` lines have no remove button: turn Backlink context off in the settings, or edit the text. The list does not show what Kiro CLI loads on its side, such as MCP servers, steering or skills (see Settings -> Kirodian -> Kiro -> Loaded context).
- **Turning it off:** there is no setting that turns these off. Clear the selection to drop the selected text, the browser text or the Canvas nodes. Remove the chip to drop the open-note link, or use Excluded tags to keep notes out of the context.

## Kirodian-specific features

Features added by Kirodian on top of Claudian. Add new ones here as they land.

### Agent selector

Choose which Kiro agent handles the chat, right from the chat toolbar.

![Agent selector](assets/agent-selector.png)

- **How to use:** open the **Agent** chip in the chat input toolbar and pick an agent from the menu. The menu lists the agents that `kiro-cli agent list` reports (built-in, global, and workspace agents) with their descriptions. The chip is hidden when only one agent is available.
- **When it applies:** the selected agent is sent to Kiro CLI with your next message.
- **Model lock:** if the selected custom agent pins a `"model"` in its definition, the model selector is locked to that model and shows the reason.
- **Side chat:** the selector applies to the main chat only. Changing it while a side chat is selected shows a notice and changes nothing.
- **Zen Mode:** not supported. In the [compact composer](assets/zen-mode-collapsed.png) only the model controls are shown, so the Agent chip is hidden. Expand the chat to change the agent.

### Credit usage

See how many Kiro credits the chat has used, right in the chat toolbar.

- **How to read it:** the chip next to the context gauge shows the credits used in this chat so far (for example `0.35 credits`). Hover it for the last turn's credits and the total.
- **When it shows:** after a turn that Kiro CLI reports credits for (V2 `meteringUsage`, V3 `turn_completion`). Nothing is shown before that. The total is saved with the chat.
- **Zen Mode:** hidden, like the other toolbar chips.

### Loaded context (MCP, steering, skills)

See what the Kiro session loaded, and whether an MCP server failed to start.

- **How to read it:** open **Settings -> Kirodian -> Kiro -> Loaded context**. It lists the MCP servers with their state (connecting, connected, failed) and tool count, the steering documents, and the skills of the latest chat session. A failed server is shown in red with its error text.
- **Warning in the chat:** when an MCP server fails while a message is being sent, the chat shows a warning notice with the server name.
- **When it shows:** after a session starts on the **V3** engine. kiro-cli V2 does not report this, so the section stays empty there. Nothing breaks if kiro-cli sends nothing.
- **What is kept:** names and states only. Tool descriptions and schemas, file paths and request headers are not stored or shown, and error texts are cut to 200 characters with tokens and URL query strings removed.

### Permission rules (V3)

See which permission rules kiro-cli loaded, and which file holds them.

- **How to read it:** open **Settings -> Kirodian -> Kiro -> Permission rules** and press **Reload**. Rules are grouped by scope. Each rule shows allow or deny, the capability (for example `fs_write`), and the targets. The section is only shown on the V3 engine.
- **Read-only:** there is no delete button. kiro-cli has no method to remove a single rule (checked on kiro-cli 3.13.0), and Kirodian does not read or write `permissions.yaml`. For a rule in the `user` scope, the list shows the file path from kiro-cli; delete the rule from that file by hand. Rules in the `kiro` (built in) and `agent` (agent profile) scopes are shown with a note that they cannot be removed here.
- **Scopes seen:** `kiro`, `user` and `agent` (kiro-cli 3.13.0). Any other scope is shown as the text kiro-cli sent. The `workspace` and `administration` scopes appear in the Kiro permissions docs but were not seen in a real answer; an `administration` rule is labelled as set by your organization.
- **Needs a chat first:** the rules are asked for one session, so Kirodian needs the id of a session that has started in this Obsidian run. Before that, the section says to start a V3 chat once and press **Reload**. Reload starts a short-lived `kiro-cli acp` process, loads that session and asks for its rules; it makes no model call and creates no new session.
- **Unpublished method:** Kirodian calls `_kiro/permissions/list`, which kiro-cli 3.13.0 does not list among the extension methods it announces at startup. It was checked only on kiro-cli 3.13.0 and may stop working in another version. If the call fails or the answer has an unknown shape, the section shows a message and nothing else changes.

### Fork a conversation (V3)

On a conversation created with the V3 engine, the fork button on a reply starts a new conversation from that reply, in a new tab or the current tab. The new conversation keeps the turns up to and including that reply, and the original conversation is not changed. Kirodian calls `session/fork` with the reply's message id, only when `kiro-cli` advertises it in `initialize`.

- **V3 only:** V2 conversations show no fork button, and a fork of a V3 conversation is always opened by V3.
- **Created on your first message:** the new `kiro-cli` session is created when you send the first message in the new conversation. Until then it is a copy of the transcript only.
- **Needs a finished reply:** a conversation with no completed reply, or a reply that was cancelled, cannot be forked.
- **Files are not touched:** a fork never changes files. To undo what Kiro wrote, see [Rewind files and conversation (V3)](#rewind-files-and-conversation-v3).

### Rewind files and conversation (V3)

On a conversation created with the V3 engine, the rewind button on one of your prompts puts the files Kiro wrote back to what they were before that prompt and cuts the conversation there. The prompt text returns to the input box. Kirodian calls kiro-cli's `_kiro/checkpoint/revertMultiple` with the prompt's message id. There is no conversation-only rewind on V3, because kiro-cli always restores files with it; use a fork for that.

- **Unpublished method, checked on 3.13.0 only:** `_kiro/checkpoint/revertMultiple` is not in the extension methods kiro-cli announces at startup. It was exercised only on kiro-cli 3.13.0 and may change or stop working in another version. If the call fails, the notice says the restore did not complete, the conversation is not rewound, and you should check your files (a failure part-way can leave some files restored).
- **What is restored:** the files that Kiro's built-in file tools wrote (create, edit, delete) from that prompt on, to their content before Kiro's first write; files Kiro created are deleted. Files you did not touch and Kiro did not write are left alone.
- **What is not restored:** changes made by a shell command (for example `>` or `>>`) were not tracked by kiro-cli 3.13.0 and are not undone. Kiro's documentation says changes by MCP tools are not tracked either; Kirodian did not test that.
- **Your edits stop the rewind:** kiro-cli overwrites files without checking whether you changed them (3.13.0). So Kirodian first compares every file Kiro wrote, from that prompt on, with what Kiro last wrote. If a file differs, cannot be read, or Kiro deleted it and it is back, the rewind stops before anything is changed and the notice lists the files. A file that a shell command changed after Kiro wrote it counts as edited. Kirodian offers no way to overwrite your edits: save or undo them yourself, then try again.
- **Some prompts cannot be rewound:** Kirodian keeps the record it needs (which files Kiro wrote, and the matching kiro-cli snapshot) in the saved state of the conversation, from the turns it ran itself. A prompt sent before this feature existed, in another session (for example before a fork), or past the last 500 turns has no record and the notice says so. A turn that was cancelled or failed, or that changed several files in one tool call, also blocks any rewind that reaches past it, because Kirodian cannot verify it.
- **Needs the snapshots:** the comparison reads kiro-cli's snapshot files under `~/.kiro/sessions/` (read only). If kiro-cli removed them, the rewind stops.
- **V3 only:** V2 conversations show no rewind button.

### kiro-cli sessions (V3)

**Settings -> Kirodian -> Kiro -> kiro-cli sessions (V3)** lists the sessions in kiro-cli's V3 store and deletes the ones Kirodian created. Kirodian sends `session/list` and `session/delete` only when `kiro-cli` advertises them in `initialize`.

- **How to use:** press **Load session list**. Sessions that belong to a Kirodian conversation are listed first, each with a **Delete** button. Sessions created by other clients are listed in a collapsed, read-only group (the newest 50).
- **Only Kirodian's own sessions can be deleted:** Kirodian compares the session id with the ids its conversations have saved, both when you press **Delete** and again right before the request is sent. Anything else is refused.
- **Delete asks first:** the dialog says the deletion cannot be undone. It removes the session from kiro-cli and deletes the Kirodian conversation that uses it. A conversation that is running is not deleted.
- **What it removes:** on kiro-cli 3.10.2 (V3) `session/delete` removed the session's own folder in `~/.kiro/sessions/<workspace hash>/`. The workspace folder stays. It does not remove V2 history files (`~/.kiro/sessions/cli/`), and a V2 session is not listed.
- **V3 only:** the section is hidden while the ACP engine is V2.

### Model credit rate

- **What it shows:** in the model selector, each model's description ends with the rate kiro-cli reports, for example `Claude Sonnet 5.5 model with 1M context window · 1.3 Credit`. The unit is shown as reported, because what a multiplier means depends on your Kiro plan.
- **When it shows:** after the model list is refreshed. Models for which kiro-cli reports no rate show nothing. Works on V2 (`--list-models`) and V3 (session model options).

### Obsidian instructions

kiro-cli ignores `_meta.systemPromptOverride` on both engines, so Kirodian sends its instructions inside the prompt: the Obsidian conventions, your Custom Instructions, the project paragraph, and the "do not use tools" rule for one-shot requests such as title generation. They go at the end of the **first** prompt of a conversation, in a `<kirodian_instructions>` tag, and are hidden when the chat is shown again.

- **First turn only:** a conversation reopened with `session/load` is not sent the instructions again. If you change Custom Instructions in the middle of a conversation, the change reaches the next conversation, not the following turns.
- **Cost:** the first turn is about 5.4 KB (about 1.4k tokens) larger. Later turns are not.

### ACP engine (V2 / V3)

Choose which `kiro-cli` engine Kirodian launches: **Settings -> Kirodian -> Kiro -> ACP engine**. The default is **V3**. Choose **V2** to use features V3 does not support yet (see below). Kirodian always passes `--agent-engine` itself, so the `acp.agentEngine` setting of kiro-cli does not decide the engine. If the engine that actually starts differs from your choice (for example kiro-cli older than 2.36), the chat fails with an error that names both engines (not when kiro-cli is not logged in; see below).

- **One way only:** a conversation created with V3 cannot be opened with V2. Switching back to V2 keeps the V3 conversations in the list, but opening one shows an error.
- **Safe mode follows your Kiro settings:** actions you have allowed in Kiro (for example a shell command or an MCP tool in your allow list) run without asking, and everything else asks first. Kirodian switches the V3 `autopilot` option to `off` so approvals are requested. A shell command with output redirection (`>`) is not asked about by V3 itself; keep write protection in your Kiro permission settings. Kirodian does not create a Safe-only agent.
- **Accept file changes (V3 only):** a third permission mode between Safe and YOLO. Kirodian asks kiro-cli for its `edit-workspace` policy preset when it opens the session (`_meta.kiro.policyPreset`), so file writes inside the vault run without a prompt, and Kirodian also approves the end-of-turn "Review changes" prompt. Shell commands and anything else not allowed in your Kiro settings still ask, and a write outside the vault still asks (checked on kiro-cli 3.13.0). A shell command that writes with `>` is not a file edit for kiro-cli, so it follows the shell rules above. YOLO differs in that it approves every request, shell commands included. Switching to or from this mode restarts `kiro-cli` and reloads the conversation, because the preset is only read when a session opens. On V2 the mode is not offered (V2 ignores the preset), and a stored value runs as Safe.
- **Approval prompt shows the change and lets you save a rule (V3):** the prompt for a file write shows the target file and the new content (the previous content is not shown at that point). The follow-up "Review changes" prompt shows the old and new text per file. For "Always allow" and "Always deny", you pick where kiro-cli keeps the rule: this session (memory only, gone when the session ends), this workspace, or all workspaces. Each choice names the exact resource kiro-cli asked about (for example one file path or one command); Kirodian never adds a wildcard. kiro-cli stores the rule, and Kirodian neither reads nor writes the file. Kirodian cannot remove a rule: to remove one, delete it by hand from `~/.kiro/workspace-roots/<hash>/permissions.yaml` (this workspace) or `~/.kiro/settings/permissions.yaml` (all workspaces); see the [Kiro permissions docs](https://kiro.dev/docs/permissions/). **Settings -> Kirodian -> Kiro -> Permission rules** lists the rules kiro-cli loaded, read-only (see [Permission rules (V3)](#permission-rules-v3)). The V2 prompt is unchanged.
- **Works on V3:** chat and streaming, approvals, YOLO, model / reasoning effort / mode selection (mode ids are V3's own: `vibe`, `plan`, ...), slash commands and skills, context usage, credit usage, restoring a conversation after a restart (Kirodian replays it through `kiro-cli`, so it needs `kiro-cli` to start), [forking a conversation](#fork-a-conversation-v3), and [rewinding files and conversation](#rewind-files-and-conversation-v3).
- **Agent selector on V3:** it lists the modes the V3 session advertises (`vibe`, `plan`, ...). Custom agents in a workspace `.kiro/agents/<name>.json` or in `~/.kiro/agents/<name>.json` are advertised as modes too (checked on kiro-cli 3.12.0). Kirodian does not run `kiro-cli agent list` on V3, because it reports V2 ids.
- **Not supported on V2:** rewind (restoring a conversation and its file changes to an earlier message). Kirodian shows no rewind action on V2. V3 has it with limits: [Rewind files and conversation (V3)](#rewind-files-and-conversation-v3).
- **Not supported on V3 yet:** initial model / effort values for a new session (the mode is passed when an earlier session confirmed it; the model and effort are set right after the session is created), and the history files V2 conversations are read from.
- **Not applied on V2 or V3 (checked on kiro-cli 3.10.2):** `_meta.yoloMode` and `_meta.modelId`. kiro-cli ignores them on both engines. YOLO still works because Kirodian answers approval requests itself; model and mode are set with separate calls.
- **Slash skills run on V3 only:** on V2, `/<skill>` is treated as plain text.
- **Not logged in:** run `kiro-cli login` first. A not-logged-in kiro-cli starts the same way on both engines, so Kirodian cannot tell which one started and shows the login message instead of an engine error.

### Compact and export a session (V3)

Shrink a long conversation's context, or save the conversation as a file, from the command palette. Both need the **V3** engine (see [ACP engine](#acp-engine-v2--v3)).

- **How to use:** open the command palette and run **Compact session** or **Export session**. The commands appear only while the active chat has a running Kiro session that has finished its turn, and only when your `kiro-cli` advertises them in its `initialize` response (`extensionMethods`: `_kiro/session/compact`, `_kiro/session/export`). They are hidden on V2, while a turn is running, and after Kiro was released for being idle (send a message to bring it back).
- **Compact:** Kiro summarizes the conversation, so it uses a model call and credits. The context gauge shows the lower usage afterwards.
- **Export:** a save dialog lets you choose where the `.zip` goes (`session.json` and `messages.jsonl`). Kirodian then deletes the temporary copy `kiro-cli` made, so nothing is left behind and nothing is written to your vault unless you choose it. If your Obsidian build has no save dialog, the file goes through a browser download instead.
- **Context gauge tooltip:** on V3 it points to **Compact session** instead of `/compact`, which V3 does not have. V2 still says `/compact`.

## Requirements

- [Kiro CLI](https://kiro.dev/) v2.6.0+ (2.36+ for the default V3 engine; see below), installed and authenticated
- Kirodian drives `kiro-cli` on the V3 engine by default, which needs Kiro CLI 2.36+. V2 is a setting you can choose (see [ACP engine (V2 / V3)](#acp-engine-v2--v3)).
- An active Kiro subscription
- Obsidian v1.13.0+
- Obsidian desktop app (macOS, Linux, or Windows)

## Installation

### Via BRAT (recommended)

Kirodian is not yet in the Obsidian community plugin registry, so updates are delivered through [BRAT](https://github.com/TfTHacker/obsidian42-brat) (Beta Reviewer's Auto-update Tool), which tracks this repository's GitHub Releases.

1. Install **BRAT** from Obsidian → Settings → Community plugins → Browse → search "BRAT".
2. In BRAT settings, choose **Add Beta Plugin** and enter `oppapili/kirodian`.
3. Enable **Kirodian** in Settings → Community plugins.

BRAT keeps Kirodian up to date from this repo's Releases.

### From source (development)

1. Clone this repository into your vault's plugins folder:
   ```bash
   cd /path/to/vault/.obsidian/plugins
   git clone https://github.com/oppapili/kirodian.git
   cd kirodian
   ```

2. Install dependencies and build:
   ```bash
   npm ci
   npm run build
   ```

3. Enable the plugin in Obsidian:
   - Settings → Community plugins → Enable "Kirodian"

### Development

```bash
# Watch mode
npm run dev

# Production build
npm run build
```

## Data location

Kirodian stores its data in the plugin folder, `.obsidian/plugins/kirodian/` (the config folder name follows your vault setting). Removing the plugin removes this data with it.

| Path | Contents |
|---|---|
| `kirodian-settings.json` | Settings |
| `projects/` | Project records and the default project memory files |
| `sessions/` | Session history, including per-device sessions |

To keep session history out of Git, add one line to your vault's `.gitignore`:

```gitignore
.obsidian/plugins/kirodian/sessions/
```

If your vault has a `.claudian` folder from an earlier version, Kirodian copies its settings, sessions and projects into the plugin folder on first launch. It never deletes or edits `.claudian`, and never overwrites a file that already exists in the plugin folder. You can delete `.claudian` yourself once you have confirmed everything arrived.

## Network use and external access

- **Network.** Kirodian itself makes no calls to remote servers. It has no update check, no analytics and no web requests of its own. All traffic to Kiro's services comes from the `kiro-cli` process that Kirodian starts. The only socket Kirodian opens is a local HTTP endpoint bound to `127.0.0.1` on a random port, which `kiro-cli` uses to call Kirodian's session tools. It is not reachable from other machines.
- **Child process.** Kirodian starts `kiro-cli` as a child process (`kiro-cli acp`) and talks to it over standard input and output. This is how every chat turn runs.
- **Files outside your vault.** Kirodian reads and writes outside the vault in these places:
  - The `kiro-cli` executable, found on your `PATH` or at the path you set in settings. It is needed to start Kiro CLI.
  - `~/.kiro/`, where Kiro CLI keeps its native session history (`~/.kiro/sessions`). Kirodian reads it to list and resume sessions.
  - Anything your Kiro CLI permissions allow. Kiro works as an agent and can read and write files outside the vault. Safe mode asks before actions that your Kiro permission settings do not allow.
  - Kirodian's own data stays inside the vault, in `.obsidian/plugins/kirodian/` (see [Data location](#data-location)).
- **Account.** Kirodian requires an active Kiro subscription and a signed-in Kiro CLI.
- **Telemetry.** Kirodian sends no telemetry. Kiro CLI has its own telemetry setting (see [Privacy](#privacy)).

## Privacy

Kirodian does not intentionally collect telemetry. When you use Kiro CLI, requests and data handling are governed by Kiro CLI and its associated services.

You can disable code and content sharing with AWS and telemetry collection through Kiro CLI settings:

```bash
# Disable code and content sharing with AWS
kiro-cli settings codeWhisperer.shareCodeWhispererContentWithAWS false

# Disable telemetry collection
kiro-cli settings telemetry.enabled false
```

These settings control Kiro CLI's behavior and do not change Kirodian's own functionality.

## Troubleshooting

### Getting help

For installation and configuration guidance, refer to the [Kiro CLI documentation](https://kiro.dev/docs/cli/). If you have a feature request or encounter a bug, please [submit a GitHub issue](https://github.com/oppapili/kirodian/issues).

## Architecture

```
src/
├── main.ts                      # Plugin entry point and sole composition root
├── composition/                 # Host objects and view wiring shared by app and features
├── app/                         # Startup, conversations, settings, and storage
├── core/                        # Provider-neutral execution, registry, and type contracts
│   ├── execution/               # Run, session snapshot, and interaction primitives
│   ├── providers/               # Provider registry and workspace services
│   ├── process/                 # CLI discovery and managed child processes
│   ├── prompt/                  # Prompt and context encoding
│   ├── auxiliary/               # Shared provider auxiliary services
│   └── ...                      # bootstrap, commands, rpc, security, storage, tools, types
├── providers/
│   ├── kiro/                    # Kiro CLI ACP adaptor, native history (V2 files, V3 `session/load` replay), models, and tools
│   └── acp/                     # Agent Client Protocol shared transport
├── features/
│   ├── chat/                    # Sidebar chat: tabs, workspace lifecycle, controllers, renderers
│   ├── inline-edit/             # Inline edit modal and provider-backed edit services
│   └── settings/                # Settings shell, provider tabs, Vault skill management
├── shared/                      # Reusable UI components, settings controls, mention/dropdown
├── i18n/                        # Internationalization (10 locales)
├── utils/                       # Domain-free leaf helpers
└── style/                       # Modular CSS
```

Design documents live in `docs/architecture/`:

- `upstream-fork-policy.md`: how Kirodian follows upstream Claudian (the single source of truth for the sync policy).
- `upstream-compatibility.md`: per-sync record of upstream design changes and their impact on Kirodian.

The release history is in `CHANGELOG.md` at the repository root.

## Contributing

Issues and focused pull requests are welcome. Issues are the preferred starting point: describe the problem, reproduction steps, and environment clearly so it can be investigated.

Before opening a pull request, please read the [contribution guide](CONTRIBUTING.md). Pull requests must explain the problem, the proposed solution, why the approach is appropriate, and how the change was validated. Pull requests that add a new provider are not accepted; the guide explains this maintenance and product-quality boundary in detail.

### Upstream sync skills

The policy for syncing with upstream Claudian is in `docs/architecture/upstream-fork-policy.md`. The procedure is kept as project skills in `.kiro/skills/` (four `SKILL.md` files, written in Japanese). Start from `.kiro/skills/sync-upstream/SKILL.md`; see `.kiro/skills/README.md` for the list and how KiroCrew loads them.

### AI code review (@kiro)

This repository has an on-demand AI code review workflow (`.github/workflows/kiro-review.yml`). Comment `@kiro` on a pull request and Kiro CLI reviews it. There is no automatic trigger; it runs only when you ask.

If you work from a fork and want the review in your own repository, set a `KIRO_API_KEY` secret on the fork (a Kiro **Pro / Pro+ / Power** subscription is required — the free tier does not work):

```bash
gh secret set KIRO_API_KEY --repo <your-account>/kirodian
```

Secrets are not inherited from the upstream repository, so a fork without its own `KIRO_API_KEY` simply skips the review (the CI stays green). See [CONTRIBUTING.md](CONTRIBUTING.md) for the full setup.

## License

Licensed under the [MIT License](LICENSE).
