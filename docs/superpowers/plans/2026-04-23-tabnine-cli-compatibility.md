# Tabnine CLI Compatibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Tabnine CLI as a second CLI provider alongside Claude Code, allowing both to coexist in the same office with separate hook installations and agent lifecycles.

**Architecture:** New `server/src/providers/hook/tabnine/` module mirrors the Claude provider. Extension and webview get minimal additive wiring so launches can target either CLI. Tabnine lacks a `--session-id` flag, so a pending-cwd adoption path binds a launched terminal to its first `SessionStart` hook.

**Tech Stack:** TypeScript, Node.js, Vitest (server tests), React (webview), esbuild.

**Spec:** `docs/superpowers/specs/2026-04-23-tabnine-cli-compatibility-design.md`

**Phases (each ends at a shippable commit):**
- **Phase A (Tasks 1-6)** — Tabnine provider library. Ships a dormant-but-tested module. No user-visible change yet.
- **Phase B (Tasks 7-11)** — Extension plumbing. Tabnine can be launched programmatically and tracked end-to-end.
- **Phase C (Tasks 12-14)** — Webview UX. `+ Agent` picker and Settings toggle go live.

---

## Phase A — Provider Library

### Task 1: Scaffold Tabnine provider directory & constants

**Files:**
- Create: `server/src/providers/hook/tabnine/constants.ts`

- [ ] **Step 1: Write the file**

Create `server/src/providers/hook/tabnine/constants.ts` with the full content:

```ts
/**
 * Tabnine-specific constants. Mirrors providers/hook/claude/constants.ts.
 * Tabnine CLI is a Codota fork of Gemini CLI; hook events use Gemini names.
 */

/** Output filename after esbuild compiles tabnine-hook.ts to CJS. */
export const TABNINE_HOOK_SCRIPT_NAME = 'tabnine-hook.js';

/** Hook events to install in ~/.tabnine/agent/settings.json.
 *  BeforeTool/AfterTool       -> toolStart/toolEnd.
 *  BeforeAgent/AfterAgent     -> userTurn/turnEnd (agent loop start/end).
 *  SessionStart/SessionEnd    -> session lifecycle.
 *  Notification               -> permission prompts (via notification_type). */
export const TABNINE_HOOK_EVENTS = [
  'SessionStart',
  'SessionEnd',
  'BeforeAgent',
  'AfterAgent',
  'BeforeTool',
  'AfterTool',
  'Notification',
] as const;

/** Path segments for Tabnine's user-level config directory. */
export const TABNINE_SETTINGS_DIR_SEGMENTS = ['.tabnine', 'agent'] as const;
export const TABNINE_SETTINGS_FILE_NAME = 'settings.json';

/** Binary name; resolved via PATH. On macOS/Linux installs into ~/.local/bin. */
export const TABNINE_BINARY = 'tabnine';
```

- [ ] **Step 2: Verify it compiles**

Run: `cd server && npx tsc --noEmit`
Expected: no errors for this file.

- [ ] **Step 3: Commit**

```bash
git add server/src/providers/hook/tabnine/constants.ts
git commit -m "feat(tabnine): scaffold constants for Tabnine provider"
```

---

### Task 2: Tool status formatter with tests

**Files:**
- Create: `server/src/providers/hook/tabnine/tabnine.ts` (partial — `formatToolStatus` only)
- Create: `server/__tests__/tabnineFormat.test.ts`

- [ ] **Step 1: Write the failing test**

Create `server/__tests__/tabnineFormat.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { formatToolStatus } from '../src/providers/hook/tabnine/tabnine.js';

describe('tabnine.formatToolStatus', () => {
  it('formats read_file with basename', () => {
    expect(formatToolStatus('read_file', { absolute_path: '/a/b/c.ts' })).toBe('Reading c.ts');
    expect(formatToolStatus('read_file', { file_path: '/a/b/c.ts' })).toBe('Reading c.ts');
  });

  it('formats write_file / edit_file', () => {
    expect(formatToolStatus('write_file', { file_path: '/x/y.md' })).toBe('Writing y.md');
    expect(formatToolStatus('edit_file', { file_path: '/x/y.md' })).toBe('Editing y.md');
  });

  it('truncates long shell commands', () => {
    const long = 'echo ' + 'a'.repeat(100);
    const out = formatToolStatus('run_shell_command', { command: long });
    expect(out.startsWith('Running: ')).toBe(true);
    expect(out.length).toBeLessThan(long.length);
    expect(out.endsWith('…')).toBe(true);
  });

  it('maps generic search/web tools', () => {
    expect(formatToolStatus('glob', {})).toBe('Searching files');
    expect(formatToolStatus('search_file_content', {})).toBe('Searching code');
    expect(formatToolStatus('google_web_search', {})).toBe('Searching the web');
    expect(formatToolStatus('web_fetch', {})).toBe('Fetching web content');
    expect(formatToolStatus('list_directory', {})).toBe('Listing directory');
    expect(formatToolStatus('save_memory', {})).toBe('Saving memory');
  });

  it('falls back to generic default for unknown tools', () => {
    expect(formatToolStatus('totally_new_thing', {})).toBe('Using totally_new_thing');
  });

  it('tolerates missing or non-object input', () => {
    expect(formatToolStatus('read_file')).toBe('Reading ');
    expect(formatToolStatus('read_file', null as unknown as object)).toBe('Reading ');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:server -- tabnineFormat.test.ts`
Expected: FAIL — module `../src/providers/hook/tabnine/tabnine.js` missing.

- [ ] **Step 3: Create `tabnine.ts` with just the formatter**

Create `server/src/providers/hook/tabnine/tabnine.ts`:

```ts
import * as path from 'path';

import { BASH_COMMAND_DISPLAY_MAX_LENGTH } from '../../../constants.js';

export function formatToolStatus(toolName: string, input?: unknown): string {
  const inp = (input ?? {}) as Record<string, unknown>;
  const base = (p: unknown) => (typeof p === 'string' ? path.basename(p) : '');
  // Gemini CLI exposes paths as `file_path` or `absolute_path` depending on the tool.
  const filePath = (inp.file_path ?? inp.absolute_path) as unknown;
  switch (toolName) {
    case 'read_file':
      return `Reading ${base(filePath)}`;
    case 'write_file':
      return `Writing ${base(filePath)}`;
    case 'edit_file':
    case 'replace':
      return `Editing ${base(filePath)}`;
    case 'run_shell_command':
    case 'shell': {
      const cmd = (inp.command as string) || '';
      return `Running: ${cmd.length > BASH_COMMAND_DISPLAY_MAX_LENGTH ? cmd.slice(0, BASH_COMMAND_DISPLAY_MAX_LENGTH) + '…' : cmd}`;
    }
    case 'glob':
      return 'Searching files';
    case 'grep':
    case 'search_file_content':
      return 'Searching code';
    case 'google_web_search':
    case 'web_search':
      return 'Searching the web';
    case 'web_fetch':
      return 'Fetching web content';
    case 'list_directory':
    case 'ls':
      return 'Listing directory';
    case 'save_memory':
      return 'Saving memory';
    default:
      return `Using ${toolName}`;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm run test:server -- tabnineFormat.test.ts`
Expected: PASS (all 7 cases green).

- [ ] **Step 5: Commit**

```bash
git add server/src/providers/hook/tabnine/tabnine.ts server/__tests__/tabnineFormat.test.ts
git commit -m "feat(tabnine): add tool status formatter for Gemini tool vocabulary"
```

---

### Task 3: Hook event normalization with tests

**Files:**
- Modify: `server/src/providers/hook/tabnine/tabnine.ts`
- Create: `server/__tests__/tabnineNormalize.test.ts`

- [ ] **Step 1: Write the failing test**

Create `server/__tests__/tabnineNormalize.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { normalizeHookEvent } from '../src/providers/hook/tabnine/tabnine.js';

function event(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    session_id: 'abc-123',
    hook_event_name: 'BeforeTool',
    cwd: '/tmp/work',
    timestamp: '2026-04-23T00:00:00Z',
    ...overrides,
  };
}

describe('tabnine.normalizeHookEvent', () => {
  it('maps BeforeTool to toolStart with synthesized id', () => {
    const out = normalizeHookEvent(
      event({
        hook_event_name: 'BeforeTool',
        tool_name: 'read_file',
        tool_input: { file_path: '/x.ts' },
      }),
    );
    expect(out?.sessionId).toBe('abc-123');
    expect(out?.event.kind).toBe('toolStart');
    if (out?.event.kind === 'toolStart') {
      expect(out.event.toolName).toBe('read_file');
      expect(out.event.toolId).toMatch(/^hook-\d+$/);
      expect(out.event.input).toEqual({ file_path: '/x.ts' });
    }
  });

  it('maps AfterTool to toolEnd with current sentinel', () => {
    const out = normalizeHookEvent(event({ hook_event_name: 'AfterTool' }));
    expect(out?.event).toEqual({ kind: 'toolEnd', toolId: 'current' });
  });

  it('maps BeforeAgent to userTurn', () => {
    const out = normalizeHookEvent(event({ hook_event_name: 'BeforeAgent', prompt: 'hi' }));
    expect(out?.event).toEqual({ kind: 'userTurn' });
  });

  it('maps AfterAgent to turnEnd', () => {
    const out = normalizeHookEvent(event({ hook_event_name: 'AfterAgent' }));
    expect(out?.event).toEqual({ kind: 'turnEnd' });
  });

  it('maps SessionStart with source', () => {
    const out = normalizeHookEvent(event({ hook_event_name: 'SessionStart', source: 'resume' }));
    expect(out?.event).toEqual({ kind: 'sessionStart', source: 'resume' });
  });

  it('maps SessionEnd with reason', () => {
    const out = normalizeHookEvent(event({ hook_event_name: 'SessionEnd', reason: 'clear' }));
    expect(out?.event).toEqual({ kind: 'sessionEnd', reason: 'clear' });
  });

  it('maps Notification with permission type to permissionRequest', () => {
    const out = normalizeHookEvent(
      event({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }),
    );
    expect(out?.event).toEqual({ kind: 'permissionRequest' });
  });

  it('drops Notification without permission type', () => {
    const out = normalizeHookEvent(
      event({ hook_event_name: 'Notification', notification_type: 'info' }),
    );
    expect(out).toBeNull();
  });

  it('drops BeforeModel / AfterModel / BeforeToolSelection / PreCompress', () => {
    for (const name of ['BeforeModel', 'AfterModel', 'BeforeToolSelection', 'PreCompress']) {
      expect(normalizeHookEvent(event({ hook_event_name: name }))).toBeNull();
    }
  });

  it('drops malformed events (missing session_id or event name)', () => {
    expect(normalizeHookEvent({ hook_event_name: 'BeforeTool' })).toBeNull();
    expect(normalizeHookEvent({ session_id: 'x' })).toBeNull();
    expect(normalizeHookEvent({ session_id: 'x', hook_event_name: 123 })).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:server -- tabnineNormalize.test.ts`
Expected: FAIL — `normalizeHookEvent` is not exported.

- [ ] **Step 3: Add `normalizeHookEvent` to `tabnine.ts`**

Append to `server/src/providers/hook/tabnine/tabnine.ts`:

```ts
import type { AgentEvent } from '../../../provider.js';

export function normalizeHookEvent(
  raw: Record<string, unknown>,
): { sessionId: string; event: AgentEvent } | null {
  const eventName = raw.hook_event_name;
  const sessionId = raw.session_id;
  if (typeof eventName !== 'string' || typeof sessionId !== 'string') return null;

  switch (eventName) {
    case 'BeforeTool': {
      const toolName = typeof raw.tool_name === 'string' ? raw.tool_name : '';
      const toolInput =
        typeof raw.tool_input === 'object' && raw.tool_input !== null
          ? (raw.tool_input as Record<string, unknown>)
          : {};
      return {
        sessionId,
        event: {
          kind: 'toolStart',
          toolId: `hook-${Date.now()}`,
          toolName,
          input: toolInput,
        },
      };
    }

    case 'AfterTool':
      return { sessionId, event: { kind: 'toolEnd', toolId: 'current' } };

    case 'BeforeAgent':
      return { sessionId, event: { kind: 'userTurn' } };

    case 'AfterAgent':
      return { sessionId, event: { kind: 'turnEnd' } };

    case 'SessionStart':
      return {
        sessionId,
        event: {
          kind: 'sessionStart',
          source: typeof raw.source === 'string' ? raw.source : undefined,
        },
      };

    case 'SessionEnd':
      return {
        sessionId,
        event: {
          kind: 'sessionEnd',
          reason: typeof raw.reason === 'string' ? raw.reason : undefined,
        },
      };

    case 'Notification': {
      const ntype = raw.notification_type;
      // Tabnine currently emits `permission_prompt` for permission dialogs.
      // If new permission-related types appear, add them here.
      if (ntype === 'permission_prompt') {
        return { sessionId, event: { kind: 'permissionRequest' } };
      }
      return null;
    }

    case 'BeforeModel':
    case 'AfterModel':
    case 'BeforeToolSelection':
    case 'PreCompress':
    default:
      return null;
  }
}
```

Also add the `import type { AgentEvent }` line to the top of the file (keep the existing imports).

- [ ] **Step 4: Run tests to verify pass**

Run: `npm run test:server -- tabnineNormalize.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/providers/hook/tabnine/tabnine.ts server/__tests__/tabnineNormalize.test.ts
git commit -m "feat(tabnine): normalize Gemini hook events to AgentEvent union"
```

---

### Task 4: Hook installer for `~/.tabnine/agent/settings.json`

**Files:**
- Create: `server/src/providers/hook/tabnine/tabnineHookInstaller.ts`
- Create: `server/__tests__/tabnineHookInstaller.test.ts`

- [ ] **Step 1: Write the failing test**

Create `server/__tests__/tabnineHookInstaller.test.ts`:

```ts
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let tmpBase: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => tmpBase };
});

const { areHooksInstalled, installHooks, uninstallHooks } = await import(
  '../src/providers/hook/tabnine/tabnineHookInstaller.js'
);

function settingsPath(): string {
  return path.join(tmpBase, '.tabnine', 'agent', 'settings.json');
}
function readSettings(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(settingsPath(), 'utf-8'));
}

describe('tabnineHookInstaller', () => {
  beforeEach(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-tabnine-test-'));
    fs.mkdirSync(path.join(tmpBase, '.tabnine', 'agent'), { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch { /* ignore */ }
  });

  it('installHooks creates hooks entries for each tracked event', () => {
    installHooks();
    const hooks = readSettings().hooks as Record<string, unknown[]>;
    for (const ev of ['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool', 'Notification']) {
      expect(hooks[ev], ev).toHaveLength(1);
    }
  });

  it('installHooks is idempotent', () => {
    installHooks();
    installHooks();
    const hooks = readSettings().hooks as Record<string, unknown[]>;
    expect(hooks['BeforeTool']).toHaveLength(1);
  });

  it('preserves unrelated user hook entries', () => {
    // Pre-seed a user's own BeforeTool entry
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: {
          BeforeTool: [
            { matcher: 'run_shell_command', hooks: [{ type: 'command', command: '/user/custom.sh' }] },
          ],
        },
      }),
    );
    installHooks();
    const hooks = readSettings().hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    // User entry still present
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command === '/user/custom.sh')).toBe(true);
    // Our entry also present
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command.includes('tabnine-hook.js'))).toBe(true);
  });

  it('uninstallHooks removes only our entries', () => {
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: {
          BeforeTool: [
            { matcher: 'run_shell_command', hooks: [{ type: 'command', command: '/user/custom.sh' }] },
          ],
        },
      }),
    );
    installHooks();
    uninstallHooks();
    const hooks = readSettings().hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    // User entry preserved
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command === '/user/custom.sh')).toBe(true);
    // Our entry removed
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command.includes('tabnine-hook.js'))).toBe(false);
  });

  it('uninstallHooks drops empty arrays and an empty hooks key', () => {
    installHooks();
    uninstallHooks();
    const settings = readSettings();
    expect(settings.hooks).toBeUndefined();
  });

  it('areHooksInstalled reflects install/uninstall state', () => {
    expect(areHooksInstalled()).toBe(false);
    installHooks();
    expect(areHooksInstalled()).toBe(true);
    uninstallHooks();
    expect(areHooksInstalled()).toBe(false);
  });

  it('preserves unrelated top-level keys in settings.json', () => {
    fs.writeFileSync(settingsPath(), JSON.stringify({ model: { name: 'keep-me' }, ui: { theme: 'Default' } }));
    installHooks();
    const settings = readSettings();
    expect(settings.model).toEqual({ name: 'keep-me' });
    expect(settings.ui).toEqual({ theme: 'Default' });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run test:server -- tabnineHookInstaller.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Create the installer**

Create `server/src/providers/hook/tabnine/tabnineHookInstaller.ts`:

```ts
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { HOOK_SCRIPTS_DIR } from '../../../constants.js';
import {
  TABNINE_HOOK_EVENTS,
  TABNINE_HOOK_SCRIPT_NAME,
  TABNINE_SETTINGS_DIR_SEGMENTS,
  TABNINE_SETTINGS_FILE_NAME,
} from './constants.js';

const HOOK_SCRIPT_MARKER = TABNINE_HOOK_SCRIPT_NAME;

interface TabnineHookEntry {
  matcher?: string;
  hooks: Array<{ type: string; command: string; timeout?: number }>;
}

interface TabnineSettings {
  hooks?: Record<string, TabnineHookEntry[]>;
  [key: string]: unknown;
}

function getSettingsPath(): string {
  return path.join(os.homedir(), ...TABNINE_SETTINGS_DIR_SEGMENTS, TABNINE_SETTINGS_FILE_NAME);
}

function getHookScriptPath(): string {
  return path.join(os.homedir(), HOOK_SCRIPTS_DIR, TABNINE_HOOK_SCRIPT_NAME);
}

function readSettings(): TabnineSettings {
  const p = getSettingsPath();
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf-8')) as TabnineSettings;
  } catch (e) {
    console.error(`[Pixel Agents] Failed to read Tabnine settings: ${e}`);
  }
  return {};
}

function writeSettings(settings: TabnineSettings): void {
  const p = getSettingsPath();
  const dir = path.dirname(p);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = p + '.pixel-agents-tmp';
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf-8');
    fs.renameSync(tmp, p);
  } catch (e) {
    console.error(`[Pixel Agents] Failed to write Tabnine settings: ${e}`);
  }
}

function isOurHookEntry(entry: TabnineHookEntry): boolean {
  return entry.hooks.some((h) => h.command.includes(HOOK_SCRIPT_MARKER));
}

function makeHookCommand(): string {
  return `node "${getHookScriptPath()}"`;
}

function makeHookEntry(): TabnineHookEntry {
  // Empty matcher matches all tools (Tabnine treats it as "apply to all").
  return {
    matcher: '',
    hooks: [{ type: 'command', command: makeHookCommand(), timeout: 5000 }],
  };
}

export function areHooksInstalled(): boolean {
  const settings = readSettings();
  if (!settings.hooks) return false;
  return TABNINE_HOOK_EVENTS.every((event) => {
    const entries = settings.hooks?.[event];
    return Array.isArray(entries) && entries.some(isOurHookEntry);
  });
}

export function installHooks(): void {
  const settings = readSettings();
  if (!settings.hooks) settings.hooks = {};
  let changed = false;
  for (const event of TABNINE_HOOK_EVENTS) {
    if (!Array.isArray(settings.hooks[event])) settings.hooks[event] = [];
    const entries = settings.hooks[event];
    const filtered = entries.filter((e) => !isOurHookEntry(e));
    filtered.push(makeHookEntry());
    if (JSON.stringify(filtered) !== JSON.stringify(entries)) {
      settings.hooks[event] = filtered;
      changed = true;
    }
  }
  if (changed) {
    writeSettings(settings);
    console.log('[Pixel Agents] Hooks installed in ~/.tabnine/agent/settings.json');
  }
}

export function uninstallHooks(): void {
  const settings = readSettings();
  if (!settings.hooks) return;
  let changed = false;
  for (const event of Object.keys(settings.hooks)) {
    const entries = settings.hooks[event];
    if (!Array.isArray(entries)) continue;
    const filtered = entries.filter((e) => !isOurHookEntry(e));
    if (filtered.length !== entries.length) {
      settings.hooks[event] = filtered;
      changed = true;
    }
    if (settings.hooks[event].length === 0) delete settings.hooks[event];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
  if (changed) {
    writeSettings(settings);
    console.log('[Pixel Agents] Hooks removed from ~/.tabnine/agent/settings.json');
  }
}

export function copyHookScript(extensionPath: string): void {
  const src = path.join(extensionPath, 'dist', 'hooks', TABNINE_HOOK_SCRIPT_NAME);
  const dst = getHookScriptPath();
  const dstDir = path.dirname(dst);
  try {
    if (!fs.existsSync(dstDir)) fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(src)) {
      console.warn(`[Pixel Agents] Tabnine hook script not found at ${src}`);
      return;
    }
    fs.copyFileSync(src, dst);
    fs.chmodSync(dst, 0o700);
    console.log(`[Pixel Agents] Tabnine hook script installed at ${dst}`);
  } catch (e) {
    console.error(`[Pixel Agents] Failed to copy Tabnine hook script: ${e}`);
  }
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `npm run test:server -- tabnineHookInstaller.test.ts`
Expected: PASS (7 cases).

- [ ] **Step 5: Commit**

```bash
git add server/src/providers/hook/tabnine/tabnineHookInstaller.ts server/__tests__/tabnineHookInstaller.test.ts
git commit -m "feat(tabnine): add hook installer for ~/.tabnine/agent/settings.json"
```

---

### Task 5: Hook script (stdin → server POST) + integration test

**Files:**
- Create: `server/src/providers/hook/tabnine/hooks/tabnine-hook.ts`

- [ ] **Step 1: Create the hook script**

Create `server/src/providers/hook/tabnine/hooks/tabnine-hook.ts` (nearly identical to claude-hook.ts — only the URL path differs):

```ts
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

import { HOOK_API_PREFIX, SERVER_JSON_DIR, SERVER_JSON_NAME } from '../../../../constants.js';
import type { ServerConfig } from '../../../../server.js';

const SERVER_JSON = path.join(os.homedir(), SERVER_JSON_DIR, SERVER_JSON_NAME);

async function main(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(input);
  } catch {
    process.exit(0);
  }

  let server: ServerConfig;
  try {
    server = JSON.parse(fs.readFileSync(SERVER_JSON, 'utf-8'));
  } catch {
    process.exit(0);
  }

  const body = JSON.stringify(data);
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: server.port,
        path: `${HOOK_API_PREFIX}/tabnine`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: `Bearer ${server.token}`,
        },
        timeout: 2000,
      },
      () => resolve(),
    );
    req.on('error', () => resolve());
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
    req.end(body);
  });
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
```

- [ ] **Step 2: Verify it compiles**

Run: `cd server && npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add server/src/providers/hook/tabnine/hooks/tabnine-hook.ts
git commit -m "feat(tabnine): add hook script for stdin -> server forwarding"
```

Integration test (spawning the compiled script) is deferred to Task 6 once esbuild emits the bundle.

---

### Task 6: Fix esbuild `buildHooks()` path bug and extend for Tabnine

**Files:**
- Modify: `esbuild.js`

- [ ] **Step 1: Read current `buildHooks()`**

The current function uses a stale path (`providers/file/hooks/claude-hook.ts`) that no longer exists, so the file-existence guard silently skips the build. We'll fix the Claude entry and add the Tabnine one in the same pass.

- [ ] **Step 2: Replace `buildHooks()`**

Replace the entire `buildHooks` function in `esbuild.js` with:

```js
/**
 * Bundle hook scripts (TypeScript) to dist/hooks via esbuild.
 * Produces self-contained CJS files with shebangs for the host CLI to execute.
 */
function buildHooks() {
  const HOOK_ENTRIES = [
    {
      in: path.join(
        __dirname,
        'server', 'src', 'providers', 'hook', 'claude', 'hooks', 'claude-hook.ts',
      ),
      out: 'claude-hook.js',
    },
    {
      in: path.join(
        __dirname,
        'server', 'src', 'providers', 'hook', 'tabnine', 'hooks', 'tabnine-hook.ts',
      ),
      out: 'tabnine-hook.js',
    },
  ];
  const outdir = path.join(__dirname, 'dist', 'hooks');
  for (const entry of HOOK_ENTRIES) {
    if (!fs.existsSync(entry.in)) {
      console.warn(`ℹ️  hook entry not found: ${entry.in}`);
      continue;
    }
    require('esbuild').buildSync({
      entryPoints: { [entry.out.replace(/\.js$/, '')]: entry.in },
      bundle: true,
      platform: 'node',
      target: 'node18',
      format: 'cjs',
      outdir,
      banner: { js: '#!/usr/bin/env node' },
    });
  }
  console.log('✓ Built hooks/ → dist/hooks/');
}
```

(The `entryPoints` object form sets the output filename; `{ 'claude-hook': '...claude-hook.ts' }` produces `dist/hooks/claude-hook.js`.)

- [ ] **Step 3: Build and verify both hooks emit**

Run: `npm run build`
Expected: build succeeds; `ls dist/hooks/` shows both `claude-hook.js` AND `tabnine-hook.js`.

Run: `ls -l dist/hooks/`
Expected output (sizes non-zero):
```
claude-hook.js
tabnine-hook.js
```

- [ ] **Step 4: Quick smoke test — hook script executes and exits**

Run:
```bash
echo '{"session_id":"x","hook_event_name":"BeforeTool"}' | node dist/hooks/tabnine-hook.js; echo "exit=$?"
```
Expected: exits with `exit=0` (with no pixel-agents server running it fails silently by design).

- [ ] **Step 5: Commit**

```bash
git add esbuild.js
git commit -m "build: fix hook bundler path and add tabnine-hook entry"
```

---

### Task 7: Integration test for Tabnine hook script + provider registration

**Files:**
- Create: `server/__tests__/tabnine-hook.test.ts`
- Modify: `server/src/providers/hook/tabnine/tabnine.ts` (add exported `tabnineProvider`)
- Modify: `server/src/providers/index.ts`
- Modify: `server/src/provider.ts` (add optional `requiresPreassignedSessionId`)

- [ ] **Step 1: Add optional flag on `HookProvider`**

Edit `server/src/provider.ts`. Inside the `HookProvider` interface, add (above `getSessionDirs?`):

```ts
  /** If false, the extension does not pre-assign a session id at launch;
   *  the provider learns it from the first SessionStart hook. Defaults to true
   *  so existing providers (Claude) keep their behavior. */
  readonly requiresPreassignedSessionId?: boolean;
```

- [ ] **Step 2: Export `tabnineProvider`**

Append to `server/src/providers/hook/tabnine/tabnine.ts`:

```ts
import type { HookProvider } from '../../../provider.js';
import {
  areHooksInstalled as installerAreHooksInstalled,
  installHooks as installerInstallHooks,
  uninstallHooks as installerUninstallHooks,
} from './tabnineHookInstaller.js';
import { TABNINE_BINARY } from './constants.js';

function installHooks(_serverUrl: string, _authToken: string): Promise<void> {
  installerInstallHooks();
  return Promise.resolve();
}
function uninstallHooks(): Promise<void> {
  installerUninstallHooks();
  return Promise.resolve();
}
function areHooksInstalled(): Promise<boolean> {
  return Promise.resolve(installerAreHooksInstalled());
}

export const tabnineProvider: HookProvider = {
  kind: 'hook',
  id: 'tabnine',
  displayName: 'Tabnine CLI',
  requiresPreassignedSessionId: false,

  normalizeHookEvent,

  installHooks,
  uninstallHooks,
  areHooksInstalled,

  formatToolStatus,
  permissionExemptTools: new Set(),
  subagentToolNames: new Set(),

  // No getSessionDirs / sessionFilePattern / team — no transcript fallback, no teams.
  buildLaunchCommand: (_sessionId, cwd) => ({
    command: TABNINE_BINARY,
    args: [],
    env: { PWD: cwd },
  }),
};
```

Move/deduplicate any imports so `import type { AgentEvent } ...` appears only once at the top.

- [ ] **Step 3: Register in provider index**

Edit `server/src/providers/index.ts`. Append:

```ts
export { tabnineProvider } from './hook/tabnine/tabnine.js';
export { copyHookScript as copyTabnineHookScript } from './hook/tabnine/tabnineHookInstaller.js';
```

(Rename of the Claude re-export is deferred to avoid breaking existing imports; we just add new named exports.)

- [ ] **Step 4: Write the failing integration test**

Create `server/__tests__/tabnine-hook.test.ts` (modeled after `claude-hook.test.ts`):

```ts
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HOOK_API_PREFIX, SERVER_JSON_DIR, SERVER_JSON_NAME } from '../src/constants.js';

const HOOK_SCRIPT = path.resolve(__dirname, '..', '..', 'dist', 'hooks', 'tabnine-hook.js');

describe('tabnine-hook script', () => {
  let server: http.Server;
  let port: number;
  let receivedPath = '';
  let receivedAuth = '';
  let receivedBody = '';
  let tmpHome: string;

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tabnine-hook-test-'));
    fs.mkdirSync(path.join(tmpHome, SERVER_JSON_DIR), { recursive: true });

    server = http.createServer((req, res) => {
      receivedPath = req.url ?? '';
      receivedAuth = (req.headers['authorization'] as string) ?? '';
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        receivedBody = body;
        res.writeHead(200);
        res.end('ok');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    if (!addr || typeof addr !== 'object') throw new Error('no addr');
    port = addr.port;

    fs.writeFileSync(
      path.join(tmpHome, SERVER_JSON_DIR, SERVER_JSON_NAME),
      JSON.stringify({ port, pid: process.pid, token: 'test-token', startedAt: Date.now() }),
    );
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('POSTs to /api/hooks/tabnine with bearer token and body', () => {
    const payload = JSON.stringify({
      session_id: 'abc-123',
      hook_event_name: 'BeforeTool',
      tool_name: 'read_file',
    });
    const result = spawnSync('node', [HOOK_SCRIPT], {
      input: payload,
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(receivedPath).toBe(`${HOOK_API_PREFIX}/tabnine`);
    expect(receivedAuth).toBe('Bearer test-token');
    expect(JSON.parse(receivedBody)).toMatchObject({
      session_id: 'abc-123',
      hook_event_name: 'BeforeTool',
      tool_name: 'read_file',
    });
  });
});
```

- [ ] **Step 5: Build + run the integration test**

Run: `npm run build && npm run test:server -- tabnine-hook.test.ts`
Expected: PASS.

- [ ] **Step 6: Run full server test suite**

Run: `npm run test:server`
Expected: PASS — all existing Claude tests still green, new Tabnine tests green.

- [ ] **Step 7: Commit**

```bash
git add server/src/provider.ts server/src/providers/hook/tabnine/tabnine.ts server/src/providers/index.ts server/__tests__/tabnine-hook.test.ts
git commit -m "feat(tabnine): register provider and add hook script integration test"
```

**Phase A complete.** The Tabnine provider is fully built and tested, but not yet wired to the extension. Nothing user-visible has changed.

---

## Phase B — Extension Plumbing

### Task 8: Thread `providerId` through `AgentState` persistence

**Files:**
- Modify: `src/types.ts` (add `providerId?` on `PersistedAgent`)
- Modify: `src/agentManager.ts` (`persistAgents` writes it, `restoreAgents` reads it with Claude default, `launchNewTerminal` sets it)
- Modify: `src/fileWatcher.ts` (line 836 comment and any provider assumptions — mostly informational)

- [ ] **Step 1: Update `PersistedAgent`**

Edit `src/types.ts`. Inside `PersistedAgent`, add after `folderName?: string;`:

```ts
  /** CLI provider that owns this agent. Defaults to 'claude' when missing (old persisted data). */
  providerId?: string;
```

- [ ] **Step 2: Update `AgentState` (no-op on type — field already present as `providerId?`)**

Verify `AgentState.providerId` exists (it does today, line 36 of `src/types.ts`). No change required to the type; we just populate it from here on.

- [ ] **Step 3: Update `persistAgents`**

Edit `src/agentManager.ts`. In `persistAgents` (around line 289), add `providerId: agent.providerId ?? 'claude',` to the object being pushed into `persisted`:

```ts
    persisted.push({
      id: agent.id,
      sessionId: agent.sessionId,
      terminalName: agent.terminalRef?.name ?? '',
      isExternal: agent.isExternal || undefined,
      jsonlFile: agent.jsonlFile,
      projectDir: agent.projectDir,
      folderName: agent.folderName,
      providerId: agent.providerId ?? 'claude',
      teamName: agent.teamName,
      agentName: agent.agentName,
      isTeamLead: agent.isTeamLead,
      leadAgentId: agent.leadAgentId,
      teamUsesTmux: agent.teamUsesTmux,
    });
```

- [ ] **Step 4: Update `restoreAgents`**

In the same file, in `restoreAgents` (around line 355) where the `AgentState` object is built, set `providerId: p.providerId ?? 'claude',` alongside `teamName` / `agentName`. Also set `hooksOnly: p.providerId === 'tabnine'` so the engine knows this agent has no transcript. Insert these two lines in the initializer just before `teamName:`:

```ts
      providerId: p.providerId ?? 'claude',
      hooksOnly: (p.providerId ?? 'claude') !== 'claude',
```

- [ ] **Step 5: Update `launchNewTerminal`**

In `launchNewTerminal` (around line 108), add `providerId: 'claude',` to the AgentState initializer (directly after `hookDelivered: false`):

```ts
    hookDelivered: false,
    providerId: 'claude',
```

This is still the Claude-only launch path; Tabnine launches land in Task 10.

- [ ] **Step 6: Type-check**

Run: `npm run lint && npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/agentManager.ts
git commit -m "refactor: persist providerId on agent state (default claude)"
```

---

### Task 9: HookEventHandler multi-provider dispatch

**Files:**
- Modify: `src/PixelAgentsViewProvider.ts` (build one handler per provider)
- Modify: `server/src/hookEventHandler.ts` (no change — each instance already handles one provider)

**Context:** `HookEventHandler` already takes a single provider in its constructor (line 89). The cleanest path is one handler instance per provider, keyed by providerId. The top-level callback in `PixelAgentsServer.onHookEvent` dispatches by `providerId`.

- [ ] **Step 1: Replace the single `hookEventHandler` field with a map**

In `src/PixelAgentsViewProvider.ts`, find the line:

```ts
  private hookEventHandler: HookEventHandler | null = null;
```

Replace with:

```ts
  private hookEventHandlers: Map<string, HookEventHandler> = new Map();
```

- [ ] **Step 2: Update the constructor to build both handlers**

Find the current `new HookEventHandler(...)` construction (around line 127). Replace with a loop that builds one handler per registered provider:

```ts
    const providers: HookProvider[] = [claudeProvider, tabnineProvider];
    for (const provider of providers) {
      const handler = new HookEventHandler(
        this.agents,
        this.waitingTimers,
        this.permissionTimers,
        () => this.webview,
        provider,
        this.watchAllSessions,
      );
      handler.setLifecycleCallbacks({
        // existing callbacks — paste them verbatim from the current single-handler construction
      });
      this.hookEventHandlers.set(provider.id, handler);
    }
```

(Keep the existing lifecycle callback object; just move it into the loop body.)

Add the imports at the top if missing:

```ts
import type { HookProvider } from '../server/src/provider.js';
import { claudeProvider, tabnineProvider } from '../server/src/providers/index.js';
```

- [ ] **Step 3: Update `onHookEvent` dispatch**

Find where `PixelAgentsServer.onHookEvent` is wired (search for `onHookEvent`). Replace the current single-handler forwarding with:

```ts
    this.server.onHookEvent((providerId, raw) => {
      const handler = this.hookEventHandlers.get(providerId);
      if (!handler) {
        console.warn(`[Pixel Agents] Hook: no handler for provider ${providerId}`);
        return;
      }
      handler.handleEvent(providerId, raw);
    });
```

- [ ] **Step 4: Update `registerAgentHook` / `unregisterAgentHook`**

Find `registerAgentHook` (around line 322). Replace with provider-aware versions:

```ts
  registerAgentHook(agent: AgentState): void {
    const pid = agent.providerId ?? 'claude';
    this.hookEventHandlers.get(pid)?.registerAgent(agent.sessionId, agent.id);
  }

  unregisterAgentHook(agent: AgentState): void {
    const pid = agent.providerId ?? 'claude';
    this.hookEventHandlers.get(pid)?.unregisterAgent(agent.sessionId);
  }
```

- [ ] **Step 5: Update `dispose()`**

Find `dispose()` and replace the single-handler dispose with:

```ts
    for (const handler of this.hookEventHandlers.values()) {
      handler.dispose();
    }
    this.hookEventHandlers.clear();
```

- [ ] **Step 6: Type-check + run existing tests**

Run: `npm run build && npm test`
Expected: build succeeds, all tests still pass (Claude behavior untouched — single provider path goes through the 'claude' handler).

- [ ] **Step 7: Commit**

```bash
git add src/PixelAgentsViewProvider.ts
git commit -m "refactor: route hook events per-provider via handler map"
```

---

### Task 10: Tabnine launch path + pending-cwd adoption

**Files:**
- Modify: `src/agentManager.ts` (new `launchTabnineTerminal`; extend `AgentState` seed)
- Modify: `src/types.ts` (add `pendingCwd?: string` + `pendingProvider?: string` to `AgentState`)
- Modify: `src/PixelAgentsViewProvider.ts` (wire `openAgent` message; lifecycle callback for pending-cwd adoption)

- [ ] **Step 1: Add pending-state fields**

Edit `src/types.ts`. Inside `AgentState`, add near `hooksOnly?`:

```ts
  /** Set on Tabnine agents between terminal spawn and first SessionStart hook.
   *  Matched against the hook payload's `cwd` to bind sessionId. */
  pendingCwd?: string;
  /** Timestamp when the terminal was launched (for pending-timeout diagnostics). */
  pendingSince?: number;
```

- [ ] **Step 2: Add a launchNewTerminal variant for providers without preassigned session IDs**

Edit `src/agentManager.ts`. Add a new function `launchTabnineTerminal` below `launchNewTerminal`:

```ts
/**
 * Launch a Tabnine terminal. Unlike Claude, Tabnine assigns its own session id,
 * which we learn from the first SessionStart hook. Agent is created in a pending
 * state and bound via `bindPendingTabnineAgent` once the hook arrives.
 */
export function launchTabnineTerminal(
  nextAgentIdRef: { current: number },
  nextTerminalIndexRef: { current: number },
  agents: Map<number, AgentState>,
  activeAgentIdRef: { current: number | null },
  webview: vscode.Webview | undefined,
  persistAgents: () => void,
  folderPath?: string,
): void {
  const folders = vscode.workspace.workspaceFolders;
  const cwd = folderPath || folders?.[0]?.uri.fsPath || os.homedir();
  const isMultiRoot = !!(folders && folders.length > 1);
  const idx = nextTerminalIndexRef.current++;
  const terminal = vscode.window.createTerminal({ name: `Tabnine #${idx}`, cwd });
  terminal.show();
  terminal.sendText('tabnine');

  const id = nextAgentIdRef.current++;
  const folderName = isMultiRoot && cwd ? path.basename(cwd) : undefined;
  const agent: AgentState = {
    id,
    sessionId: '', // placeholder; bound via SessionStart hook
    terminalRef: terminal,
    isExternal: false,
    projectDir: cwd,
    jsonlFile: '', // Tabnine: no transcript
    fileOffset: 0,
    lineBuffer: '',
    activeToolIds: new Set(),
    activeToolStatuses: new Map(),
    activeToolNames: new Map(),
    activeSubagentToolIds: new Map(),
    activeSubagentToolNames: new Map(),
    backgroundAgentToolIds: new Set(),
    isWaiting: false,
    permissionSent: false,
    hadToolsInTurn: false,
    lastDataAt: 0,
    linesProcessed: 0,
    seenUnknownRecordTypes: new Set(),
    folderName,
    hookDelivered: false,
    hooksOnly: true,
    providerId: 'tabnine',
    pendingCwd: cwd,
    pendingSince: Date.now(),
    inputTokens: 0,
    outputTokens: 0,
  };

  agents.set(id, agent);
  activeAgentIdRef.current = id;
  persistAgents();
  console.log(`[Pixel Agents] Terminal: Tabnine agent ${id} - launched, awaiting SessionStart`);
  webview?.postMessage({ type: 'agentCreated', id, folderName });
}

/**
 * Bind a pending Tabnine agent to the session id reported by its first SessionStart hook.
 * Returns the agent id if a pending agent matched the given cwd, or null otherwise.
 */
export function bindPendingTabnineAgent(
  sessionId: string,
  cwd: string,
  agents: Map<number, AgentState>,
  persistAgents: () => void,
): number | null {
  let oldest: { id: number; agent: AgentState } | null = null;
  for (const [id, agent] of agents) {
    if (agent.providerId !== 'tabnine') continue;
    if (!agent.pendingCwd) continue;
    if (path.resolve(agent.pendingCwd).toLowerCase() !== path.resolve(cwd).toLowerCase()) continue;
    if (!oldest || (agent.pendingSince ?? 0) < (oldest.agent.pendingSince ?? 0)) {
      oldest = { id, agent };
    }
  }
  if (!oldest) return null;
  oldest.agent.sessionId = sessionId;
  oldest.agent.pendingCwd = undefined;
  oldest.agent.pendingSince = undefined;
  persistAgents();
  console.log(
    `[Pixel Agents] Terminal: Tabnine agent ${oldest.id} - bound to session ${sessionId.slice(0, 8)}...`,
  );
  return oldest.id;
}
```

- [ ] **Step 3: Wire the `openAgent` / `openClaude` webview message**

Edit `src/PixelAgentsViewProvider.ts`. Replace the current `if (message.type === 'openClaude')` block with provider-aware dispatch:

```ts
      if (message.type === 'openClaude' || message.type === 'openAgent') {
        const prevAgentIds = new Set(this.agents.keys());
        const provider = (message.provider as string | undefined) ?? 'claude';
        if (provider === 'tabnine') {
          launchTabnineTerminal(
            this.nextAgentId,
            this.nextTerminalIndex,
            this.agents,
            this.activeAgentId,
            this.webview,
            this.persistAgents,
            message.folderPath as string | undefined,
          );
        } else {
          await launchNewTerminal(
            this.nextAgentId,
            this.nextTerminalIndex,
            this.agents,
            this.activeAgentId,
            this.knownJsonlFiles,
            this.fileWatchers,
            this.pollingTimers,
            this.waitingTimers,
            this.permissionTimers,
            this.jsonlPollTimers,
            this.projectScanTimer,
            this.webview,
            this.persistAgents,
            message.folderPath as string | undefined,
            message.bypassPermissions as boolean | undefined,
          );
        }
        for (const [id, agent] of this.agents) {
          if (!prevAgentIds.has(id) && agent.sessionId) {
            // Only register once sessionId is bound (Claude: immediate; Tabnine: after SessionStart)
            this.registerAgentHook(agent);
          }
        }
      } else if ...
```

Also add the import:

```ts
import { launchNewTerminal, launchTabnineTerminal, bindPendingTabnineAgent } from './agentManager.js';
```

- [ ] **Step 4: Hook SessionStart into pending-agent binding**

In the same file, find where the Tabnine handler's lifecycle callbacks are set (inside the loop from Task 9). For the Tabnine handler specifically, set `onExternalSessionDetected` to bind pending agents first and only fall through to external-session creation if nothing matched:

```ts
    if (provider.id === 'tabnine') {
      handler.setLifecycleCallbacks({
        onExternalSessionDetected: (sessionId, _transcriptPath, cwd) => {
          const boundId = bindPendingTabnineAgent(
            sessionId,
            cwd,
            this.agents,
            this.persistAgents,
          );
          if (boundId !== null) {
            // Agent was waiting; register now that sessionId is known
            const agent = this.agents.get(boundId);
            if (agent) this.registerAgentHook(agent);
            return;
          }
          // No pending agent matched. Tabnine has no transcript; ignore external sessions.
          console.log(
            `[Pixel Agents] Hook: Tabnine SessionStart for unknown cwd ${cwd}, ignoring`,
          );
        },
        onSessionEnd: (agentId, reason) => {
          console.log(`[Pixel Agents] Tabnine agent ${agentId} ended: ${reason}`);
          const agent = this.agents.get(agentId);
          if (agent) {
            agent.terminalRef?.dispose();
            // existing removal flow fires via agentClosed terminal listener
          }
        },
      });
    } else {
      // Claude: keep existing callbacks
      handler.setLifecycleCallbacks({ /* existing object */ });
    }
```

- [ ] **Step 5: Type-check + build**

Run: `npm run build`
Expected: clean build.

- [ ] **Step 6: Manual smoke test (optional, useful)**

1. Press F5 to launch Extension Dev Host.
2. In Dev Host, open the Pixel Agents panel.
3. Settings → enable "Hooks: Tabnine CLI" (arrives in Task 13; for now, verify via the VS Code command palette or temporarily trigger `openAgent` with provider=tabnine via dev tools).
4. Observe that `tabnine` launches in a new terminal, a character appears, and its sessionId binds after SessionStart.

(If Task 13 UI isn't in place yet, this smoke test can be deferred.)

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/agentManager.ts src/PixelAgentsViewProvider.ts
git commit -m "feat(tabnine): add launch + pending-cwd session adoption"
```

---

### Task 11: Install both hook scripts + both installers on activation

**Files:**
- Modify: `src/PixelAgentsViewProvider.ts`

- [ ] **Step 1: Extend activation-time hook install**

In `src/PixelAgentsViewProvider.ts`, find the block that calls `installHooks()` and `copyHookScript()` under `if (hooksEnabled)` (around line 258). Replace with per-provider install:

```ts
        const hooksEnabled = this.context.globalState.get<boolean>(GLOBAL_KEY_HOOKS_ENABLED, true);
        this.hooksEnabled.current = hooksEnabled;
        if (hooksEnabled) {
          installHooks();
          copyHookScript(this.context.extensionPath);
        }

        const tabnineHooksEnabled = this.context.globalState.get<boolean>(
          GLOBAL_KEY_TABNINE_HOOKS_ENABLED,
          false,
        );
        this.tabnineHooksEnabled.current = tabnineHooksEnabled;
        if (tabnineHooksEnabled) {
          installTabnineHooks();
          copyTabnineHookScript(this.context.extensionPath);
        }
```

- [ ] **Step 2: Add the corresponding `setTabnineHooksEnabled` message handler**

Mirror the existing `setHooksEnabled` handler (around line 410) for Tabnine:

```ts
      } else if (message.type === 'setTabnineHooksEnabled') {
        const enabled = message.enabled as boolean;
        this.context.globalState.update(GLOBAL_KEY_TABNINE_HOOKS_ENABLED, enabled);
        this.tabnineHooksEnabled.current = enabled;
        if (enabled) {
          installTabnineHooks();
          copyTabnineHookScript(this.context.extensionPath);
          console.log('[Pixel Agents] Tabnine hooks enabled by user');
        } else {
          uninstallTabnineHooks();
          console.log('[Pixel Agents] Tabnine hooks disabled by user');
        }
```

- [ ] **Step 3: Add the new imports and the globalState key**

Top of `src/PixelAgentsViewProvider.ts`, add:

```ts
import {
  installHooks as installTabnineHooks,
  uninstallHooks as uninstallTabnineHooks,
} from '../server/src/providers/hook/tabnine/tabnineHookInstaller.js';
import { copyTabnineHookScript } from '../server/src/providers/index.js';
```

And alongside other `hooksEnabled` fields, add:

```ts
  tabnineHooksEnabled = { current: false };
```

In `src/constants.ts`, add:

```ts
export const GLOBAL_KEY_TABNINE_HOOKS_ENABLED = 'pixel-agents.tabnineHooksEnabled';
```

Also import it at the top of `PixelAgentsViewProvider.ts`:

```ts
import { GLOBAL_KEY_TABNINE_HOOKS_ENABLED } from './constants.js';
```

- [ ] **Step 4: Include the flag in the `settingsLoaded` payload**

Find the handler that posts `settingsLoaded` (search `'settingsLoaded'` in PixelAgentsViewProvider). Add `tabnineHooksEnabled: this.tabnineHooksEnabled.current` to the payload.

- [ ] **Step 5: Build**

Run: `npm run build`
Expected: clean build.

- [ ] **Step 6: Commit**

```bash
git add src/PixelAgentsViewProvider.ts src/constants.ts
git commit -m "feat(tabnine): wire dual-provider hook install toggle"
```

**Phase B complete.** Tabnine is fully wired on the backend. Users need the UI picker (Phase C) to actually invoke it from the panel.

---

## Phase C — Webview UX

### Task 12: Settings toggle for Tabnine hooks

**Files:**
- Modify: `webview-ui/src/components/SettingsModal.tsx`
- Modify: `webview-ui/src/hooks/useExtensionMessages.ts` (add `tabnineHooksEnabled` state)
- Modify: `webview-ui/src/App.tsx` (pass state/toggle down)

- [ ] **Step 1: Extend the modal props & render a second checkbox**

Edit `webview-ui/src/components/SettingsModal.tsx`. Extend the interface:

```ts
interface SettingsModalProps {
  /* ...existing fields... */
  tabnineHooksEnabled: boolean;
  onToggleTabnineHooksEnabled: () => void;
}
```

And in the component body, add destructuring + a new `<Checkbox>` below the existing "Instant Detection (Hooks)" one:

```tsx
      <Checkbox
        label="Instant Detection (Hooks): Claude Code"
        checked={hooksEnabled}
        onChange={onToggleHooksEnabled}
      />
      <Checkbox
        label="Instant Detection (Hooks): Tabnine CLI"
        checked={tabnineHooksEnabled}
        onChange={onToggleTabnineHooksEnabled}
      />
```

(Also rename the existing label from "Instant Detection (Hooks)" to include "Claude Code" so the two are unambiguous.)

- [ ] **Step 2: Extend the extension messages hook**

Edit `webview-ui/src/hooks/useExtensionMessages.ts`. Add a state variable `tabnineHooksEnabled` (default `false`) alongside `hooksEnabled`. Update the `settingsLoaded` message handler to read `tabnineHooksEnabled` from the payload. Export a setter/toggle handler that posts `setTabnineHooksEnabled`.

- [ ] **Step 3: Pass props through `App.tsx`**

Edit `webview-ui/src/App.tsx`. Pass the new state + toggle to `<SettingsModal>` props.

- [ ] **Step 4: Build webview + manual verify**

Run: `npm run build:webview`
Expected: clean build.

Press F5, open settings modal, verify both checkboxes render and the new one toggles `~/.tabnine/agent/settings.json` on/off.

- [ ] **Step 5: Commit**

```bash
git add webview-ui/src/components/SettingsModal.tsx webview-ui/src/hooks/useExtensionMessages.ts webview-ui/src/App.tsx
git commit -m "feat(ui): add Tabnine hooks toggle to settings modal"
```

---

### Task 13: Split-button `+ Agent` with provider picker

**Files:**
- Modify: `webview-ui/src/components/BottomToolbar.tsx`
- Modify: `webview-ui/src/hooks/useExtensionMessages.ts` (accept `availableProviders` from settingsLoaded)
- Modify: `src/PixelAgentsViewProvider.ts` (probe installed CLIs, send `availableProviders` list)
- Modify: `src/configPersistence.ts` (persist `lastUsedProvider`)

- [ ] **Step 1: Probe for installed CLIs on the extension side**

Edit `src/PixelAgentsViewProvider.ts`. Add a helper near the top of the class:

```ts
  private detectAvailableProviders(): string[] {
    const available: string[] = ['claude']; // Claude is always an option
    try {
      const { spawnSync } = require('child_process');
      const r = spawnSync('tabnine', ['--version'], { timeout: 2000 });
      if (r.status === 0) available.push('tabnine');
    } catch { /* ignore */ }
    return available;
  }
```

Include `availableProviders: this.detectAvailableProviders()` and `lastUsedProvider: readConfig().lastUsedProvider ?? 'claude'` in the `settingsLoaded` webview payload.

- [ ] **Step 2: Extend `configPersistence.ts`**

Edit `src/configPersistence.ts`. Add `lastUsedProvider?: string` to the config schema and expose `setLastUsedProvider(providerId: string)`.

- [ ] **Step 3: Add a `setLastUsedProvider` message handler**

In `PixelAgentsViewProvider.ts`, handle:

```ts
      } else if (message.type === 'setLastUsedProvider') {
        setLastUsedProvider(message.provider as string);
```

- [ ] **Step 4: Update `BottomToolbar` to show the provider picker**

Replace the `+ Agent` button block in `BottomToolbar.tsx` with a split button whose dropdown lists available providers (when >1). Main click fires `lastUsedProvider`; dropdown click fires the chosen one and sends `setLastUsedProvider`.

Pseudo-code for the handler (preserve existing folder-picker logic for multi-root):

```tsx
  const handleAgentClick = () => {
    const provider = lastUsedProvider ?? 'claude';
    vscode.postMessage({ type: 'openAgent', provider, bypassPermissions: false });
  };

  const handleProviderSelect = (provider: string) => {
    vscode.postMessage({ type: 'setLastUsedProvider', provider });
    vscode.postMessage({ type: 'openAgent', provider, bypassPermissions: false });
  };
```

Render logic: if `availableProviders.length > 1`, show a caret `▾` next to the button that opens a small menu with one `<DropdownItem>` per provider labeled "Claude Code" / "Tabnine CLI".

Pass the new props (`availableProviders`, `lastUsedProvider`) via `App.tsx`.

- [ ] **Step 5: Build + manual verify**

Run: `npm run build`
Expected: clean build.

F5 smoke: with Tabnine installed, confirm the dropdown appears; clicking Tabnine launches `tabnine` in a new terminal and a character appears after the SessionStart hook fires.

- [ ] **Step 6: Commit**

```bash
git add src/PixelAgentsViewProvider.ts src/configPersistence.ts webview-ui/src/components/BottomToolbar.tsx webview-ui/src/hooks/useExtensionMessages.ts webview-ui/src/App.tsx
git commit -m "feat(ui): split + Agent button into per-provider picker"
```

---

### Task 14: End-to-end smoke — mock `tabnine` binary

**Files:**
- Create: `e2e/fixtures/mock-tabnine`
- Create: `e2e/tabnine.spec.ts`

- [ ] **Step 1: Write the mock binary**

Create `e2e/fixtures/mock-tabnine` (chmod +x):

```sh
#!/usr/bin/env bash
set -e
# Log invocation
mkdir -p "$HOME/.tabnine-mock"
echo "$(date +%s) $*" >> "$HOME/.tabnine-mock/invocations.log"

# Find server.json and POST a SessionStart hook
SERVER_JSON="$HOME/.pixel-agents/server.json"
if [ -f "$SERVER_JSON" ]; then
  PORT=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SERVER_JSON','utf8')).port)")
  TOKEN=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$SERVER_JSON','utf8')).token)")
  SID=$(node -e "console.log(require('crypto').randomUUID())")
  CWD="$PWD"
  BODY=$(printf '{"session_id":"%s","hook_event_name":"SessionStart","source":"startup","cwd":"%s"}' "$SID" "$CWD")
  curl -s -X POST "http://127.0.0.1:$PORT/api/hooks/tabnine" \
    -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: application/json" \
    -d "$BODY" >/dev/null || true
fi

# Keep the terminal alive for 30s
sleep 30
```

- [ ] **Step 2: Write the e2e test**

Create `e2e/tabnine.spec.ts` modeled after the existing Claude e2e test. Use the same isolated-HOME pattern and prepend `e2e/fixtures/` to PATH. Assert: `+ Agent` dropdown shows "Tabnine CLI"; after click, a character appears in the office within 10s; `$HOME/.tabnine-mock/invocations.log` contains the invocation.

- [ ] **Step 3: Run the e2e suite**

Run: `npm run build && npm run e2e`
Expected: Tabnine test passes alongside existing Claude tests.

- [ ] **Step 4: Commit**

```bash
git add e2e/fixtures/mock-tabnine e2e/tabnine.spec.ts
git commit -m "test(e2e): smoke test for Tabnine agent launch flow"
```

**Phase C complete.** The feature is fully shippable.

---

## Final verification checklist

Before opening the PR, run the full suite:

- [ ] `npm run lint` — clean
- [ ] `npm run build` — clean; `dist/hooks/claude-hook.js` and `dist/hooks/tabnine-hook.js` both present
- [ ] `npm test` — all green
- [ ] `npm run e2e` — all green
- [ ] Manual F5 smoke: Claude still launches as before; Tabnine launches via the split button when installed
- [ ] Settings toggles: both hooks toggles install/uninstall independently and preserve foreign user entries in each settings file
- [ ] Uninstall Tabnine: no residue in `~/.tabnine/agent/settings.json` (verify with `cat`)

## PR description template

Title: `feat: Tabnine CLI compatibility`

Body:
- What: Adds Tabnine CLI (Codota fork of Gemini CLI) as a second CLI provider alongside Claude Code.
- How: New provider module under `server/src/providers/hook/tabnine/`, pending-cwd adoption for Tabnine's session-id-at-first-SessionStart flow, split-button UI picker.
- Testing: Full Vitest coverage on provider library; e2e test with a mock `tabnine` binary.
- Screenshots: split-button dropdown open; Settings modal showing two hook toggles.
