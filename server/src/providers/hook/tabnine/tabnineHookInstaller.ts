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
  return {
    matcher: '',
    hooks: [{ type: 'command', command: makeHookCommand(), timeout: 5000 }],
  };
}

/** Check if Pixel Agents hooks are already installed in ~/.tabnine/agent/settings.json. */
export function areHooksInstalled(): boolean {
  const settings = readSettings();
  if (!settings.hooks) return false;
  return TABNINE_HOOK_EVENTS.every((event) => {
    const entries = settings.hooks?.[event];
    return Array.isArray(entries) && entries.some(isOurHookEntry);
  });
}

/**
 * Install Pixel Agents hook entries into ~/.tabnine/agent/settings.json for
 * each tracked event. Idempotent: removes any existing Pixel Agents entries
 * before adding fresh ones.
 */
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

/** Remove all Pixel Agents hook entries from ~/.tabnine/agent/settings.json. Cleans up empty objects. */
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

/** Copy the shipped hook script from the extension to ~/.pixel-agents/hooks/ */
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
