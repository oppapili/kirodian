# Changelog

All notable changes to Kirodian are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Kirodian adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). While the major version is 0, breaking changes are released in a minor version (`0.Y`).

## [Unreleased]

### Added

- Zoom and pan images in the chat image preview (wheel, pinch, double-click, `+`/`-`/`0`, drag, arrow keys). Images in replies now open the same preview. Taken from upstream Claudian. Not checked in a real Obsidian or on Windows (#202).
- Add a per-project icon and theme color, set in the project editor and shown in the session manager. Projects saved earlier have neither and look as before; the session manager also sizes its Projects and Sessions sections by content (#205, from upstream Claudian).
- Add Markdown Review: in reading mode, select text, run **Add review comment**, and collect several comments; **Open review comments** lists them (edit or delete) and puts them into the chat input as one message with each note path, line range and selected text. The line range is the rendered block, so it is approximate. Edit mode is not supported, and the list is not saved (#200).
- Add Bases syntax reference to Kirodian's first-turn instructions. When you ask Kiro to create or edit a `.base` file, it receives a description of the YAML structure (`filters`, `formulas`, `properties`, `views`) and property id conventions (`note.*`, `file.*`, `formula.*`). The reference is sent on the first turn only; a mid-conversation request will not carry it (#192).
- Highlight the changed words (or the changed characters, for Chinese, Japanese and Korean text) inside changed lines in the inline-edit preview and in the file-edit diffs of chat tool cards. Until now only whole lines were marked. Ported from upstream Claudian; not checked on a real Obsidian vault (#203).

### Fixed

- Fix Escape pressed to cancel an IME conversion (Japanese, Chinese, Korean) in the chat input or the session search: it is now kept in the chat view instead of reaching Obsidian, which could move focus to the note. It also no longer stops the running turn from the input box. Not checked on a real IME (#204).
- Fix `[[note|alias]]` links in a table of a chat reply or an inline-edit preview: Obsidian split the table cell at the alias `|`, so the link broke. The alias separator is now escaped when the message has a table (#204).
- Show a localized "Not yet started" label (all 10 languages) instead of the raw `Uninitialized` string for MCP servers in the **Settings → Kiro → Loaded context** list. The comparison is case-insensitive (#183).

### Fixed

- Fix `@path` drop inserting a file path and then showing "No matches" in the mention popup. The popup no longer opens after a programmatic drop insertion (#181).
- Show "Empty file" (localized) instead of "0 B" for a 0-byte image attachment chip (#182).
- Document in the README that hooks in `.kiro/hooks/*.json` did not fire in a V3 chat Kirodian started (checked on kiro-cli 3.14.0). Not checked: V2 (#198).
- Document in the README that V3 (the default engine) makes kiro-cli rewrite V2-format `.kiro/agents/*.json` in the vault and leave `.bak` files; V2 does not. Kirodian cannot prevent it (#217).
- Stop offering other chat sessions after `@`: Kiro cannot read a referenced session, so only its title was sent. The README now says so. Session references already in a draft or saved chat still send (#225).
- Fix the README: it listed rewind as "Not supported on V3 yet", which read as if V2 had it. Rewind is not supported on V2 or V3 (#216).
- Remove "Switch to V2 to use rewind" from the ACP engine setting description in all 10 languages. Rewind is not available on V2 either (#216).
- Hide the built-in `/compact` from the `/` list on V3. V3 sends it to the model as plain text and does not compact; use **Compact session**. V2 is unchanged (#215).
- Remove Claude wording from the UI text in all 10 languages: two setting descriptions now say "the agent", and 13 unused Claude-only strings are deleted (#207).

### Added

- Add a search field to the history drop-up (compact layout). It lists only the sessions whose title (or Linked content path, or project name) matches, opens the first match on Enter, and starts empty each time the menu opens. Message text is not searched (#195).
- Show where a session came from under its title in the history: `Forked from <title>` for a fork, `Started by <title>` for a session started by another session. The link is stored as `origin` in the session metadata when the session is created, so sessions created earlier show nothing (#195).
- Add the **Context (N)** list under the input box. It shows what the next message carries (the open note, Backlink context, `@path` references, selected text, a browser selection, Canvas nodes and images) with each path, an approximate size and a remove button where one exists. Context left out by Excluded tags is not listed, and the text that is sent is not shown (#188).
- Add the permission mode **Accept file changes** (V3 only): file edits in the vault run without asking, shell commands still ask (#187).
- Add the opt-in **Backlink context** setting, which sends the paths of the open note's backlinks and outgoing links with your message. Notes with an Excluded tags tag are left out of the lists (#186).
- List the permission rules kiro-cli loaded, read-only, in **Settings -> Kirodian -> Kiro -> Permission rules** (V3 only). It uses a kiro-cli method that kiro-cli does not publish (checked on 3.13.0), and removal stays a manual edit of the file shown (#189).

### Fixed

- Apply the Excluded tags setting to every context Kirodian sends (the open note, a picked file, selected text, `@` and wikilink mentions, dropped files, Inline Edit, and Canvas nodes), not only the open note. The agent reading a file by itself is not stopped (#209).

### Changed

- Document in the README the context that is sent with a message (selected text, selected browser text, selected Canvas nodes, the open note) and what the Excluded tags setting does (#185).

### Fixed

- Fix the prompt sent to the agent: it now says Kirodian instead of Claudian, and no longer tells the agent to use `claudian_*` session tools that Kiro is not given (#220).

## [0.6.0] - 2026-12-20

### Upgrade notes

Read these before updating from 0.5.0.

- **The default ACP engine is now V3, and it needs kiro-cli 2.36 or later** (#154). You can choose V2 in **Settings -> Kirodian -> Kiro -> ACP engine** (#149). If your kiro-cli is older than 2.36, the error message now tells you where to switch to V2 (#158). Some features are not supported on V3 yet (rewind); see the README section "ACP engine (V2 / V3)".
- **A conversation created with V3 cannot be opened with V2** (#138, #149). Switching back to V2 keeps the V3 conversations in the list, but opening one shows an error.
- **Kirodian data moves from `.claudian` to `.obsidian/plugins/kirodian`** (#136). On first launch Kirodian copies settings, sessions and projects from the vault's `.claudian` folder into the plugin folder. It never deletes or edits `.claudian` and never overwrites a file that already exists in the plugin folder. The settings file is now `kirodian-settings.json`. You can delete `.claudian` yourself after you have confirmed that everything arrived. To keep session history out of Git, add `.obsidian/plugins/kirodian/sessions/` to your vault's `.gitignore`.
- **Safe mode follows your Kiro permission settings** (#142). Actions you have allowed in Kiro run without asking, and everything else asks first. Kirodian does not create a dedicated read-only agent, so Safe mode is not a guarantee that nothing is written.

### Added

- Choose the kiro-cli ACP engine (V2 or V3) in settings (#149).
- Show the change in V3 approval prompts, and choose the scope (session, workspace, all workspaces) of an "Always allow" or "Always deny" rule (#155).
- Send V3 `autopilot=off` so that Safe mode gets approval requests, and support the V3 approval options (#130).
- Deliver Obsidian instructions, Custom Instructions and project text to kiro-cli in a tag at the end of the first prompt of a conversation (#163).
- Restore V3 conversations after a restart by replaying `session/load` (#138).
- Fork a V3 conversation from a reply with `session/fork` (#161).
- Compact and export a V3 session from the command palette (**Compact session**, **Export session**) (#159).
- List kiro-cli V3 sessions in settings and delete the ones Kirodian created (#165).
- Show the MCP, steering and skill status that kiro-cli V3 loaded in settings (#160).
- Show the credit multiplier next to each model (#157).
- Show the credits used in a chat next to the context gauge (#145).
- Show the context usage gauge with data from V2 and V3 (#140).
- Load the V3 command and skill list from `available_commands_update` (#137).
- Set the V3 model, reasoning effort and mode with `session/set_config_option` (#146).
- Pass the saved mode to a new V3 session as its initial mode (#164).
- Show a `kiro-cli login` hint when kiro-cli is not signed in (#144).
- Show the details of an "Internal error" in a collapsible block (#134).
- Insert the path of a dropped non-image file into the input as an `@` mention (#147).

### Changed

- Translate the English text in the Kiro settings tab (#139).
- Describe Safe mode in the UI as asking before actions that your Kiro permission settings do not allow (#142).
- Replace images that came from Claudian with Kirodian's own images (#143).
- Replace remaining "Claudian" text in the locale strings with "Kirodian" (#128).

### Fixed

- Fix dropping a non-image file (such as a PDF) doing nothing on newer Obsidian, where the dropped file no longer has a `path` property (#177).
- Fix the turn after a YOLO toggle failing with `JSON-RPC transport closed` (#152).
- Detect sub-agents from `_meta.kiro` and show their results, instead of relying on tool names that kiro-cli does not use (#113).
- Keep the session's agent ID when a sub-agent lifecycle result is handled (#132).
- Fix the first message failing with `Internal error` (`session/set_model` has no persistence classification) on the V3 engine when kiro-cli's session response lists no `model` option. V3 now never receives `session/set_model`; Kirodian skips the model request, shows a notice, and kiro-cli uses its default model (#176).
- Separate warnings and notices (for example `Warning: MCP servers failed to connect`) from the assistant text that follows them, instead of showing both on one line (#178).

### Security

- Update `ws` (8.23.2 to 8.23.4) and the `minimatch` override (11.0.12 to 11.0.33) to resolve GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525 and GHSA-p9q2-3w37-w9wr and others. `ws` is imported only by a development script and `minimatch` only by ESLint, so neither is in the production bundle (#249).
- Update `es-toolkit` (1.53.0 to 1.54.0, a dev dependency used only by tests) to resolve GHSA-mc5p-3gj7-h877, a code injection in `compat` `template`. It is not in the production bundle (#231).
- Pin the `parse5` override to 8.1.1 (a transitive dev dependency of `jsdom`, with `entities` 6.0.1 to 9.0.0) to resolve GHSA-wp8c-jm64-5g84, a denial of service in surrogate-pair handling. It affects tests only and is not in the production bundle (#224).
- Update `vite` (8.3.6 to 8.4.4, a transitive dependency of `vitest`) to resolve GHSA-p4f5-76q4-ffq7, a remote code execution in the Vite development server (#174).
- Update `semver` (7.8.5 to 7.8.6, and 6.3.1 to 6.3.2 under `eslint-plugin-import`, `eslint-plugin-react` and `node-exports-info`) to resolve GHSA-rfgr-cjwv-66j6, a ReDoS in range parsing (#174).
- Update `cross-spawn` (7.0.6 to 7.1.2), `ws` (8.21.2 to 8.23.2) and the `minimatch` override (11.0.3 to 11.0.12) to resolve new `npm audit` advisories (#133).
- Update the `@hono/node-server` override from 2.1.5 to 2.1.11 to resolve two moderate advisories reported by `npm audit` (#126).

[Unreleased]: https://github.com/oppapili/kirodian/compare/0.6.0...HEAD
[0.6.0]: https://github.com/oppapili/kirodian/compare/0.5.0...0.6.0
