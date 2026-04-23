# Design: Tabnine CLI compatibility

Status: Draft
Date: 2026-04-23
Scope: add a second CLI provider (Tabnine CLI) alongside the existing Claude Code provider, keeping both usable side-by-side.

## Motivation

Pixel Agents today is Claude-Code-specific: the `+ Agent` button spawns `claude --session-id <uuid>`, hook routing is keyed on Claude's hook event names, and the JSONL fallback expects `~/.claude/projects/<hash>/*.jsonl`. The provider registry (`server/src/providers/index.ts`) was designed for multiple CLIs but only Claude ships. We want Tabnine CLI — a Codota fork of Gemini CLI — to be a first-class peer, so users can mix Claude and Tabnine agents in the same office.

## Background: what Tabnine CLI actually exposes

Verified against a local install (v0.12.1):

- **Binary**: `tabnine` installed to `~/.local/bin/` (on PATH).
- **User settings file**: `~/.tabnine/agent/settings.json`. Hooks live under a `hooks` key, same shape as Gemini/Claude (one array per event, each entry has `matcher` + `hooks[]` with `{type: "command", command, timeout?}`).
- **Hook payload** (stdin JSON) includes `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `timestamp`. Tool events add `tool_name`, `tool_input`, and on `AfterTool` `tool_response`. `SessionStart` adds `source` (`startup|resume|clear`); `SessionEnd` adds `reason`.
- **Hook events**: `BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `BeforeModel`, `AfterModel`, `BeforeToolSelection`, `SessionStart`, `SessionEnd`, `Notification`, `PreCompress`. No sub-agent hooks, no dedicated permission hook.
- **Session launch**: no equivalent of Claude's `--session-id <uuid>`. Flags available: `--resume latest|<index>`, `--list-sessions`, `--delete-session <index>`, `--prompt` (headless), `-o text|json|stream-json`, `--yolo`, `--approval-mode`. Session IDs are assigned internally by Tabnine and surfaced only through the first `SessionStart` hook.
- **On-disk history**: `~/.tabnine/agent/history/<project-slug>/` is a **git-checkpointed workspace snapshot**, not a transcript. `~/.tabnine/agent/tmp/<slug>/logs.json` holds only user prompts (no tool_use, no assistant text). Consequence: there is **no JSONL fallback worth polling** — hooks are the only real-time signal.
- Tabnine ships `tabnine hooks migrate` which copies Claude hook entries into its own settings; useful to users but orthogonal to this work.

## Goals

1. `+ Agent` can launch either Claude or Tabnine; their characters coexist in one office.
2. Installing/uninstalling Tabnine hooks is non-destructive (preserves user's pre-existing entries and unrelated settings).
3. Tool status, turn detection, and session lifecycle work for Tabnine agents end-to-end via hooks.
4. Claude behaviour is unchanged — no regressions; persisted state from pre-Tabnine installs still loads.

## Non-goals

- No transcript file polling for Tabnine (signal isn't there).
- No Agent Teams support for Tabnine (no hook maps to teammate concepts).
- No sub-agent characters for Tabnine.
- No `--yolo` / `--approval-mode` plumbing — users set these in their own config.
- No visual badge differentiating providers in v1 — the agents look identical.
- No auto-migration from Claude hooks; users can run `tabnine hooks migrate` themselves.

## Architecture overview

The existing `HookProvider` interface already accommodates everything we need except one thing: it assumes the caller can pre-assign a session ID. To fix that without breaking Claude, we add one optional provider field and one pending-adoption branch in `hookEventHandler`. Everything else is additive.

```
server/src/
  provider.ts                                   — add optional `requiresPreassignedSessionId?: boolean` to HookProvider
  providers/index.ts                            — register tabnineProvider
  providers/hook/tabnine/                       [NEW]
    tabnine.ts                                    — HookProvider impl
    tabnineHookInstaller.ts                       — ~/.tabnine/agent/settings.json read/write
    constants.ts                                  — tool vocabulary + paths
    hooks/tabnine-hook.ts                         — bundled to dist/hooks/tabnine-hook.js
  hookEventHandler.ts                           — add pending-cwd adoption branch for SessionStart

src/
  agentManager.ts                               — track provider per agent, support pendingCwd for Tabnine
  PixelAgentsViewProvider.ts                    — accept `provider` on openAgent messages; install both hook scripts
  fileWatcher.ts                                — skip JSONL scans for agents whose provider has no getSessionDirs

webview-ui/src/
  constants.ts                                  — add Tabnine display name + provider ids
  components/BottomToolbar.tsx                  — split-button + dropdown for provider selection
  components/SettingsModal.tsx                  — second hook toggle row

esbuild.js                                      — second hook entry point

server/__tests__/
  tabnine.test.ts                               [NEW]
  tabnineHookInstaller.test.ts                  [NEW]
  tabnine-hook.test.ts                          [NEW]
```

## Detailed design

### Provider module (`server/src/providers/hook/tabnine/`)

`tabnine.ts` mirrors `claude.ts`. Key members:

```ts
export const tabnineProvider: HookProvider = {
  kind: 'hook',
  id: 'tabnine',
  displayName: 'Tabnine CLI',
  requiresPreassignedSessionId: false,          // new optional field; default true preserves Claude behavior

  normalizeHookEvent,
  installHooks, uninstallHooks, areHooksInstalled,

  formatToolStatus,
  permissionExemptTools: new Set(),
  subagentToolNames: new Set(),

  buildLaunchCommand: (_sessionId, cwd) => ({
    command: 'tabnine',
    args: [],
    env: { PWD: cwd },
  }),
  // getSessionDirs / sessionFilePattern omitted — no file fallback
  // team omitted — no Agent Teams
};
```

`normalizeHookEvent` maps Tabnine events to the shared `AgentEvent` union:

| Raw `hook_event_name`          | Emitted `AgentEvent`                      | Notes                                                      |
| ------------------------------ | ----------------------------------------- | ---------------------------------------------------------- |
| `BeforeTool`                   | `{kind:'toolStart', toolId:'hook-<ts>', toolName, input:tool_input}` | Synthesized id; Tabnine has no tool id field.  |
| `AfterTool`                    | `{kind:'toolEnd', toolId:'current'}`      | Sentinel; handler correlates with its own `currentHookToolId`. |
| `BeforeAgent`                  | `{kind:'userTurn'}`                       | Agent loop start ↔ user prompt submission.                 |
| `AfterAgent`                   | `{kind:'turnEnd'}`                        | Agent loop complete ↔ ready for user.                      |
| `SessionStart`                 | `{kind:'sessionStart', source}`           | Passes `source` through.                                   |
| `SessionEnd`                   | `{kind:'sessionEnd', reason}`             |                                                            |
| `Notification`                 | `{kind:'permissionRequest'}` when `notification_type` matches permission prompt; else drop | Exact notification types TBD in impl phase from live observation. |
| `BeforeModel` / `AfterModel` / `BeforeToolSelection` / `PreCompress` | drop       | No useful mapping today.                                    |

`formatToolStatus` uses Gemini vocabulary. Mapping table (partial — full list in `constants.ts`):

| Tool                         | Status text                 |
| ---------------------------- | --------------------------- |
| `read_file`                  | `Reading <basename>`        |
| `write_file`                 | `Writing <basename>`        |
| `edit_file`                  | `Editing <basename>`        |
| `run_shell_command` / `shell`| `Running: <cmd-truncated>`  |
| `glob`                       | `Searching files`           |
| `search_file_content`        | `Searching code`            |
| `google_web_search` / `web_search` | `Searching the web`   |
| `web_fetch`                  | `Fetching web content`      |
| `save_memory`                | `Saving memory`             |
| `list_directory`             | `Listing directory`         |
| _default_                    | `Using <toolName>`          |

The `Bash` truncation constant (`BASH_COMMAND_DISPLAY_MAX_LENGTH` from `server/src/constants.ts`) is reused.

### `tabnineHookInstaller.ts`

Mirrors `claudeHookInstaller.ts`:

- `installHooks()`: read `~/.tabnine/agent/settings.json` (create empty object if missing), ensure `hooks[EventName]` exists for each of our wanted events, append a single entry whose `command` points to `dist/hooks/tabnine-hook.js` (absolute path) and whose `matcher` is `.*` (tools) or empty (lifecycle). Preserve any existing user entries.
- `uninstallHooks()`: remove only entries whose `command` matches our installed path; leave foreign entries alone. Remove empty arrays and a now-empty `hooks` key to avoid leaving noise.
- `areHooksInstalled()`: returns true iff at least the `SessionStart` + `BeforeTool` entries exist pointing at our script.
- All writes atomic (tmp + rename) with a filesystem lock file (`settings.json.lock`) to tolerate concurrent Tabnine/us reads.

Event list we install:

```
SessionStart, SessionEnd, BeforeAgent, AfterAgent, BeforeTool, AfterTool, Notification
```

We skip `BeforeModel`, `AfterModel`, `BeforeToolSelection`, `PreCompress` to avoid creating hook overhead for events we drop.

### Hook script (`hooks/tabnine-hook.ts`)

Structurally identical to `claude-hook.ts`: read stdin JSON, look up server URL/token from `~/.pixel-agents/server.json`, POST to `/hook?provider=tabnine`, exit 0. Bundled to CJS via a new `buildHooks()` entry in `esbuild.js`. Stdout stays silent (Tabnine hooks policy: "silence is mandatory").

### Pending-session adoption

Problem: Claude lets us mint the session id up front and pass `--session-id`. Tabnine assigns its own. The hook handler today looks up the agent by `session_id` first; an unknown id goes into a pre-registration buffer, which expects a later `agentCreated` call that supplies the id. For Tabnine we never know the id, so the buffer would never drain.

Solution — minimal new branch:

1. `HookProvider` gains optional `requiresPreassignedSessionId?: boolean` (default `true`; Claude unchanged).
2. `AgentState` / `PersistedAgent` gain `provider: 'claude' | 'tabnine'`. Missing values default to `'claude'` on load.
3. `agentManager.createAgent({provider})`:
   - If `provider.requiresPreassignedSessionId !== false`: existing Claude flow — mint uuid, spawn with `--session-id`, bind immediately.
   - Else: mint a local `agentId`, mark `state.sessionId = null`, `state.pendingCwd = cwd`, `state.pendingProvider = 'tabnine'`, `state.pendingSince = Date.now()`; spawn terminal with `provider.buildLaunchCommand('', cwd)`.
4. `hookEventHandler.handleEvent` gets a pre-step: when a `SessionStart` arrives for unknown `session_id` and provider `tabnine`, find the oldest pending Tabnine agent whose `pendingCwd === cwd` (from payload). If found: bind `sessionId`, clear pending flags, flush any pre-reg buffer, continue normally. If not: existing pre-reg buffering kicks in (covers the "user launched tabnine in a random terminal" case — later `agentCreated` can claim it).
5. Timeout: a pending agent with no `SessionStart` after `PENDING_SESSION_TIMEOUT_MS` (30s, shared constant) logs a warning and stays pending. No automatic removal — user can still close the terminal manually. This matches the tolerant failure mode of the current Claude adoption path.

Ordering guarantee: the extension sends no tool/turn messages until `sessionId` is bound, so the webview can't show stale activity for a half-born agent.

### Extension backend

- `agentManager.ts`: add `provider` + pending fields to `AgentState` and `PersistedAgent`; update `restoreAgents()` to default missing `provider` to `'claude'` and skip JSONL-based restore for Tabnine agents; update persistence writer.
- `PixelAgentsViewProvider.ts`: the `openClaude` message gets renamed to `openAgent` with a required `provider: 'claude' | 'tabnine'` field (keep a compatibility alias for in-flight messages during reload). Dispatch delegates to a per-provider helper.
- `PixelAgentsViewProvider.ts`: call `installer.copyHookScript()` for both providers on activation (they write to different destination dirs).
- `fileWatcher.ts`: scan loop looks up each agent's `provider`. If `!provider.getSessionDirs`, skip the JSONL scan entirely for that agent. Terminal adoption still runs but is scoped to agents whose provider declares a file fallback.
- `configPersistence.ts`: no changes. `~/.pixel-agents/config.json` already stores cross-provider settings.

### Server

`hookEventHandler.ts` changes:

- `handleHookEvent({provider, raw})` is already parameterized by provider id in the existing comment. Add the Tabnine pending-session branch described above.
- Event buffering map is keyed on `(providerId, sessionId)`; unchanged conceptually but make sure Tabnine `SessionStart` doesn't hash a null id before binding.

`server.ts` accepts `?provider=<id>` on `/hook` (already documented in comments); we just make sure the Tabnine hook script sends it.

### Webview UI

`BottomToolbar.tsx`:

- `+ Agent` becomes a split button when ≥2 providers are installed. Main click fires last-used provider; caret (`▾`) opens a small menu listing installed providers. State `lastUsedProvider` persisted in `~/.pixel-agents/config.json`.
- If only one provider is installed (e.g. fresh install with only Claude), behaviour is visually identical to today.
- "Installed" probe = `provider.areHooksInstalled() === true` OR the binary resolves on PATH (so users can launch agents even if hooks aren't enabled; they'll fall back to text-idle detection).

`SettingsModal.tsx`:

- Add a second checkbox row "Hooks: Tabnine CLI" below the existing "Hooks: Claude Code". Each independently drives its provider's installer.
- "Hooks info" modal text updated to mention both providers.

`constants.ts` (webview): add `PROVIDER_CLAUDE = 'claude'`, `PROVIDER_TABNINE = 'tabnine'`, display names.

No rendering/engine changes — agent characters are provider-agnostic.

### Build system

`esbuild.js` currently has `buildHooks()` with one entry. Refactor to an array of entries:

```js
const HOOK_ENTRIES = [
  { in: 'server/src/providers/hook/claude/hooks/claude-hook.ts', out: 'dist/hooks/claude-hook.js' },
  { in: 'server/src/providers/hook/tabnine/hooks/tabnine-hook.ts', out: 'dist/hooks/tabnine-hook.js' },
];
```

Both emitted as CJS bundles.

### Tests

`server/__tests__/tabnine.test.ts`:
- Every `hook_event_name` through `normalizeHookEvent`, including malformed payloads (missing `session_id`, non-string `hook_event_name`, etc.).
- `Notification` permission-type branch vs drop branch.
- `formatToolStatus` for each curated Gemini tool + default.

`server/__tests__/tabnineHookInstaller.test.ts`:
- Install into empty settings → creates expected structure.
- Install over pre-existing user hook (`BeforeTool` matcher `run_shell_command`) → both entries coexist.
- Uninstall removes only our entries.
- Concurrent install + read → no corruption (exercises lock).
- Missing settings directory → created.

`server/__tests__/tabnine-hook.test.ts`:
- Builds `dist/hooks/tabnine-hook.js` as part of test setup (vitest globalSetup), spawns it with mock stdin, asserts POST body shape and URL query `?provider=tabnine`.

Existing Claude tests stay as-is. No cross-contamination — providers live in independent modules.

### Persistence & migration

Old persisted agents lack `provider`. On load (`agentManager.restoreAgents`), default them to `'claude'` silently. No on-disk format bump required. `~/.pixel-agents/layout.json` and `~/.pixel-agents/config.json` are unchanged; a new optional `lastUsedProvider` key in config is additive.

## Error handling & edge cases

- **Tabnine binary missing**: `+ Agent` dropdown omits Tabnine from the list. If the user forces it (e.g. stale cache), the spawned terminal shows `command not found`; the pending-agent timeout (30s) fires, we log a warning.
- **Concurrent hook writes**: both Claude and Tabnine installers use atomic tmp+rename and their own lock file. They target different files, so no cross-interference.
- **User edits `~/.tabnine/agent/settings.json` by hand**: our installer tolerates arbitrary other entries and only touches entries whose `command` matches our hook script path.
- **`SessionStart` with `source: resume`**: treat same as startup for adoption purposes. If `session_id` already bound, it's a no-op refresh.
- **Pending agent never resolves**: left in a quiet waiting state. The user can close the terminal; closure triggers `agentClosed` via our existing terminal lifecycle listener.
- **Claude-only installs**: zero behaviour change. Tabnine code paths are guarded by provider id at every branch.

## Rollout

Single PR on `feat/tabnine-cli-compat`. Work-order recommended to the plan writer:

1. Provider scaffolding + normalization + installer (no extension wiring yet) + its tests.
2. `esbuild.js` hook bundling.
3. Extension wiring: agent manager provider field, pending-cwd path, hook event routing branch.
4. Webview split-button + settings toggle.
5. E2E: a mock `tabnine` binary under `e2e/fixtures/` (analogous to `mock-claude`) that POSTs a canned `SessionStart` to the running server.

Ship as a single PR. No feature flag: steps 1–4 are dormant until the user explicitly enables Tabnine hooks or selects Tabnine from the split-button menu, so there is no user-visible change until the full feature lands.

## Open items for implementation

- Exact `notification_type` string(s) that mean "permission prompt" in Tabnine. Resolve by running the CLI with a permission-gated tool and observing the Notification payload; pick the actual string rather than guessing.
- Whether `--approval-mode default` causes the Notification hook to fire before the tool runs, after, or both. Same resolution path.
- Whether `BeforeAgent`/`AfterAgent` fire per-prompt or per-tool-iteration. If per-iteration, mapping to `userTurn`/`turnEnd` needs adjustment (use `SessionStart`/`idle-Notification` instead).

These do not affect the architecture, only the final mapping table in `normalizeHookEvent`.
