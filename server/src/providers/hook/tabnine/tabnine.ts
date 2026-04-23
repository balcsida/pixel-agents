import * as path from 'path';

import { BASH_COMMAND_DISPLAY_MAX_LENGTH } from '../../../constants.js';
import type { AgentEvent, HookProvider } from '../../../provider.js';
import { TABNINE_BINARY } from './constants.js';
import {
  areHooksInstalled as installerAreHooksInstalled,
  installHooks as installerInstallHooks,
  uninstallHooks as installerUninstallHooks,
} from './tabnineHookInstaller.js';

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

// ── Installer wrappers: adapt sync signatures to async interface ──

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

// ── The provider ──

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
