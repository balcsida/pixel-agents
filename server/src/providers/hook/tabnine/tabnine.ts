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
