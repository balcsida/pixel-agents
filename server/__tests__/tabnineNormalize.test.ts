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
