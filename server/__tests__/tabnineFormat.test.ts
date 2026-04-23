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
