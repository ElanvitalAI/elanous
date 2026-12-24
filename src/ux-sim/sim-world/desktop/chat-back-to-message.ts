// CHAT-BACK-TO-MESSAGE: daemon fork and draft handoff (desktop input wiring remains).
import { join } from 'node:path';
import { appendMessage, createSession, forkSessionById, loadSession } from '../../../session/index.js';
import { handleSessionsStoreFork } from '../../../nexus/api/sessions-store.js';
import type { MetaApiOpts } from '../../../nexus/api/meta-api.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-BACK-TO-MESSAGE',
  title: 'Fork an earlier message with its draft',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sessions');
    const source = createSession({ title: 'Example' }, root);
    for (const [role, content] of [['user', 'first'], ['assistant', 'answer'], ['user', 'edit me'], ['assistant', 'later']] as const) {
      appendMessage(source.id, { role, content, ts: '2026-01-01T00:00:00.000Z' }, root);
    }
    const request = new Request('http://localhost/fork', { method: 'POST', body: JSON.stringify({ beforeUser: 2 }) });
    const response = await handleSessionsStoreFork(request, source.id, { noAuth: true } as MetaApiOpts,
      { fork: (id, opts) => forkSessionById(id, opts, root) });
    const body = await response.json() as { id: string; draft?: string };
    const failures: string[] = [];
    const check = (label: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { label, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    check('fork request succeeds', response.status, 200);
    check('selected text returned as draft', body.draft, 'edit me');
    check('fork stops before selected message', loadSession(body.id, root)?.messages.map(m => m.content), ['first', 'answer']);
    check('original conversation remains available', loadSession(source.id, root)?.messages.map(m => m.content), ['first', 'answer', 'edit me', 'later']);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
