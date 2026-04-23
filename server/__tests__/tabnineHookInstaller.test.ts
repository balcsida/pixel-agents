import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let tmpBase: string;

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, homedir: () => tmpBase };
});

const { areHooksInstalled, installHooks, uninstallHooks } =
  await import('../src/providers/hook/tabnine/tabnineHookInstaller.js');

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
    } catch {
      /* ignore */
    }
  });

  it('installHooks creates hooks entries for each tracked event', () => {
    installHooks();
    const hooks = readSettings().hooks as Record<string, unknown[]>;
    for (const ev of [
      'SessionStart',
      'SessionEnd',
      'BeforeAgent',
      'AfterAgent',
      'BeforeTool',
      'AfterTool',
      'Notification',
    ]) {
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
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: {
          BeforeTool: [
            {
              matcher: 'run_shell_command',
              hooks: [{ type: 'command', command: '/user/custom.sh' }],
            },
          ],
        },
      }),
    );
    installHooks();
    const hooks = readSettings().hooks as Record<
      string,
      Array<{ hooks: Array<{ command: string }> }>
    >;
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command === '/user/custom.sh')).toBe(true);
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command.includes('tabnine-hook.js'))).toBe(
      true,
    );
  });

  it('uninstallHooks removes only our entries', () => {
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: {
          BeforeTool: [
            {
              matcher: 'run_shell_command',
              hooks: [{ type: 'command', command: '/user/custom.sh' }],
            },
          ],
        },
      }),
    );
    installHooks();
    uninstallHooks();
    const hooks = readSettings().hooks as Record<
      string,
      Array<{ hooks: Array<{ command: string }> }>
    >;
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command === '/user/custom.sh')).toBe(true);
    expect(hooks['BeforeTool'].some((e) => e.hooks[0].command.includes('tabnine-hook.js'))).toBe(
      false,
    );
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
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({ model: { name: 'keep-me' }, ui: { theme: 'Default' } }),
    );
    installHooks();
    const settings = readSettings();
    expect(settings.model).toEqual({ name: 'keep-me' });
    expect(settings.ui).toEqual({ theme: 'Default' });
  });
});
