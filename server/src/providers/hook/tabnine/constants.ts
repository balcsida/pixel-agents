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
