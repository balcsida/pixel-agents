import { spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HOOK_API_PREFIX, SERVER_JSON_DIR, SERVER_JSON_NAME } from '../src/constants.js';

const HOOK_SCRIPT = path.resolve(__dirname, '..', '..', 'dist', 'hooks', 'tabnine-hook.js');

/** Run the hook script with given stdin payload. Returns exit code. */
function runHookScript(stdin: string, env: NodeJS.ProcessEnv): Promise<{ code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn('node', [HOOK_SCRIPT], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5000,
    });
    child.on('close', (code) => resolve({ code }));
    child.stdin.write(stdin);
    child.stdin.end();
  });
}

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

  it('POSTs to /api/hooks/tabnine with bearer token and body', async () => {
    const payload = JSON.stringify({
      session_id: 'abc-123',
      hook_event_name: 'BeforeTool',
      tool_name: 'read_file',
    });
    const { code } = await runHookScript(payload, {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
    });
    expect(code).toBe(0);
    expect(receivedPath).toBe(`${HOOK_API_PREFIX}/tabnine`);
    expect(receivedAuth).toBe('Bearer test-token');
    expect(JSON.parse(receivedBody)).toMatchObject({
      session_id: 'abc-123',
      hook_event_name: 'BeforeTool',
      tool_name: 'read_file',
    });
  });
});
