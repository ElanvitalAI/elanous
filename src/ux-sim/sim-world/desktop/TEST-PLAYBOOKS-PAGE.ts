// TEST-PLAYBOOKS-PAGE — the scene boundary for the headquarters playbook door.
// The daemon is made here, at §5, while the reader and the headquarters panel stay real product code.
import assert from 'node:assert/strict';
import { readPlaybookRun, readPlaybooks, startPlaybook, stopPlaybookRun, type PlaybookRow, type RunRow } from '../../../../apps/pwa/src/lib/playbooks-api';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const playbook: PlaybookRow = {
  id: 'chat-first-answer', title: { en: 'Ask a first question', ko: '첫 질문하기' }, why: 'A first answer is visible.', area: 'chat', machines: ['mac'],
  inputs: { question: { default: 'What can you do?' } }, steps: [{ id: 'open', do: 'app.open', says: 'Open the app' }, { id: 'answer', do: 'wait', says: 'See the answer' }], last: null,
};
const run: RunRow = { id: 'run-1', playbook: playbook.id, state: 'running', commit: 'abc123', machine: 'mac-1', by: 'op', started_at: '2026-12-27T00:00:00Z', seconds: 1, replay_of: null, first_wrong: null };

export function createMadePlaybooksServer(wrong: boolean, calls: string[]) {
  const response = (body: unknown, status = 200, contentType = 'application/json') => new Response(contentType === 'application/json' ? JSON.stringify(body) : String(body), { status, headers: { 'content-type': contentType } });
  return {
    async fetchResponse(path: string, init?: RequestInit): Promise<Response> {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/v1/decisions?status=open') return response({ headquarters: true, past: false, decisions: [] });
      if (path === '/v1/graph-approvals' || path === '/v1/graph-approvals?for=operations') return response({ items: [] });
      if (path === '/v1/playbooks') return response({ playbooks: [playbook], machines: [{ id: 'mac-1', kind: 'mac', free: true }], missing: [] });
      if (path === '/v1/playbooks/runs' && init?.method === 'POST') return response({ run: { ...run, state: wrong ? 'wrong' : 'running', first_wrong: wrong ? { step: 'answer', says: 'See the answer' } : null } });
      if (path.startsWith('/v1/playbooks/runs/run-1?')) return response({ run: { ...run, state: wrong ? 'wrong' : 'ok', first_wrong: wrong ? { step: 'answer', says: 'See the answer' } : null }, steps: [{ id: 'open', state: 'ok', seconds: 0.2, expected: 'app', seen: 'app', shot: null }, { id: 'answer', state: wrong ? 'wrong' : 'ok', seconds: 1, expected: 'answer', seen: wrong ? 'blank' : 'answer', shot: wrong ? 'answer.png' : null }], log: { from: 0, lines: ['open', wrong ? 'answer: wrong' : 'answer: ok'] }, next: 2 });
      if (path.endsWith('/stop')) return response({});
      return response({ runs: [run] });
    },
  };
}

const scenario = (id: string, wrong: boolean): SimWorldScenario => ({
  id,
  title: wrong ? 'a wrong run opens on its first wrong step' : 'an operator starts a playbook and receives steps and log',
  engines: ['legacy'],
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    const calls: string[] = [];
    const client = createMadePlaybooksServer(wrong, calls);
    const catalog = await readPlaybooks(client);
    assert.equal(catalog.playbooks[0]?.id, playbook.id);
    const started = await startPlaybook(client, { playbook: playbook.id, machine: 'mac-1', inputs: { question: 'What can you do?' } });
    const detail = await readPlaybookRun(client, started.run.id, 0);
    assert.equal(detail.steps[wrong ? 1 : 0]?.state, wrong ? 'wrong' : 'ok');
    assert.ok(detail.log.lines.length > 0);
    if (wrong) assert.equal(detail.run.first_wrong?.step, 'answer');
    await stopPlaybookRun(client, started.run.id);
    assert.ok(calls.includes('GET /v1/playbooks'));
    assert.ok(calls.some((call) => call.startsWith('GET /v1/playbooks/runs/run-1?after=0')));
    assert.equal(ctx.readProduct('apps/pwa/src/components/hq/HeadquartersPage.tsx').includes('PlaybooksPanel'), true);
    assert.equal(ctx.readProduct('apps/pwa/src/components/playbooks/PlaybooksPanel.tsx').includes('data-playbooks-panel'), true);
    ctx.recorder.event('desktop.test-playbooks-page', { seed: ctx.seed, wrong, calls: calls.length });
    return { ok: true };
  },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario('TEST-PB-C1', false), scenario('TEST-PB-C2', true)];
