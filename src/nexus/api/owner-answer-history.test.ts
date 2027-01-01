import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { handleDecisions } from './decisions-route.js';
import { handleGraphApprovals } from './graph-approvals.js';
import { registerApproval } from './workflow-approvals.js';
import { handleWorkflowApprovalApprove, handleWorkflowApprovalReject } from './workflows.js';
import { createElanousSources } from '../../device-door/elanous-sources.js';
import { createAcpSessionApprovalPolicy } from '../../acp/tool-approval.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { ApprovalJourneyLedger, getApprovalJourneyLedger, installApprovalJourneyLedger } from './approval-journey.js';

const pin = 'f08694eca6870c7c40c4944026b8e76ff441c127f80d885a776131f70f760da4';
const request = () => new Request('http://local/v1/decisions?status=decided');

test('legacy ACP approval records remain visible through decided decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-acp-history-'));
  try {
    const dir = join(root, 'approval-audit');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'approvals.jsonl'), [
      JSON.stringify({ type: 'approval.requested', id: 'acp:s1:read', origin: 'acp-tool', subject: 'read', at: 1700000000000 }),
      JSON.stringify({ type: 'approval.approved', id: 'acp:s1:read', origin: 'acp-tool', surface: 'pwa', at: 1700000001000 }),
      JSON.stringify({ type: 'approval.rejected', id: 'acp:s2:write', origin: 'acp-tool', surface: 'pwa', at: 1700000002000 }),
      JSON.stringify({ type: 'approval.approved', id: 'acp:s3:run', origin: 'acp-tool', outcome: 'allow-always', at: 1700000003000 }),
      '',
    ].join('\n'));
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const response = await handleDecisions(request(), { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    expect(response.status).toBe(200);
    const body = await response.json() as { decisions: unknown[]; answers: Array<{ title: string; outcome: string; at: string; device: string | null }> };
    expect(Array.isArray(body.decisions)).toBe(true);
    expect(body.answers.map(({ title, outcome, at, device }) => ({ title, outcome, at, device }))).toEqual([
      { title: 'acp:s3:run', outcome: 'allow-always', at: '2023-11-14T22:13:23.000Z', device: null },
      { title: 'acp:s2:write', outcome: 'unknown', at: '2023-11-14T22:13:22.000Z', device: null },
      { title: 'acp:s1:read', outcome: 'approved', at: '2023-11-14T22:13:21.000Z', device: null },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workflow HTTP answers survive in the combined list and a failed audit cannot settle approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workflow-history-'));
  const previous = getApprovalJourneyLedger();
  try {
    const audit = new ApprovalJourneyLedger({ dir: join(root, 'approval-audit') });
    installApprovalJourneyLedger(audit);
    const post = (run: string, body: object = {}) => new Request(`http://local/v1/workflows/runs/${run}`, { method: 'POST', body: JSON.stringify(body) });
    const approved = registerApproval('approve-1', 'Proceed?');
    expect((await handleWorkflowApprovalApprove(post('approve-1', { response: 'ship blue' }), 'approve-1', { noAuth: true })).status).toBe(200);
    expect(await approved).toBe('ship blue');
    const rejected = registerApproval('reject-1', 'Proceed?');
    const rejection = rejected.catch(error => error.message);
    expect((await handleWorkflowApprovalReject(post('reject-1'), 'reject-1', { noAuth: true })).status).toBe(200);
    expect(await rejection).toBe('approval rejected by user');
    const pending = registerApproval('audit-fail', 'Proceed?');
    const append = audit.append.bind(audit);
    audit.append = () => { throw new Error('disk unavailable'); };
    expect((await handleWorkflowApprovalApprove(post('audit-fail'), 'audit-fail', { noAuth: true })).status).toBe(503);
    audit.append = append;
    expect((await handleWorkflowApprovalApprove(post('audit-fail'), 'audit-fail', { noAuth: true })).status).toBe(200);
    await pending;
    expect((await handleWorkflowApprovalApprove(post('audit-fail'), 'audit-fail', { noAuth: true })).status).toBe(404);
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const res = await handleDecisions(request(), { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await res.json() as { answers: Array<{ id: string; title: string; outcome: string; response?: string; at: string; device: string | null }> };
    expect(body.answers.map(x => [x.outcome, x.device]).sort()).toEqual([['approved', null], ['approved', null], ['rejected', null]]);
    expect(body.answers.every(x => Number.isFinite(Date.parse(x.at)))).toBe(true);
    expect(body.answers.find(x => x.title === 'approve-1')?.response).toBe('ship blue');
  } finally { installApprovalJourneyLedger(previous); rmSync(root, { recursive: true, force: true }); }
});

test('owner history combines real approval claims and decisions, and refuses unreadable claims', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-history-'));
  try {
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => new Date('2026-10-04T12:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const card = ledger.raise({ title: 'Colour', category: 'other', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'Blue', consequence: 'Blue' }, { key: 'b', label: 'Red', consequence: 'Red' }], recommendation: { skipped: true, reason: 'owner' }, raisedBy: { agent: 'OP' } });
    const deps = { ledger, authorize: () => true, ownerProof: () => true, federation: true, signer: null, historyRoot: root };
    expect((await handleDecisions(new Request(`http://local/v1/decisions/${card.id}/decide`, { method: 'POST', body: JSON.stringify({ choice: 'a' }) }), deps)).status).toBe(200);
    for (const graphId of ['a-graph', 'event-rule-run']) {
      const dir = join(root, 'graph-runs', graphId); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ graphId, runId: 'run', status: 'awaiting-approval', path: ['ask'], nodes: [], executed: 0, input: { version: '0.3.30' }, pending: { nodeId: 'ask', message: 'Proceed?', since: '2026-09-29T00:00:00Z', inputSha256: pin } }));
      const post = () => handleGraphApprovals(new Request(`http://local/v1/graph-approvals/${graphId}/run`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) }), { root, authorize: () => true, authReason: () => 'bearer-match' });
      expect((await post()).status).toBe(200);
      expect((await post()).status).toBe(409);
    }
    const read = async () => (await (await handleDecisions(request(), deps)).json()) as { decisions: unknown[]; answers: Array<{ kind: string; outcome: string; device: string | null; at: string }> };
    const [first, second] = await Promise.all([read(), read()]);
    expect(first).toEqual(second);
    expect(first.decisions).toHaveLength(1);
    expect(first.answers.map(row => [row.kind, row.outcome, row.device]).sort()).toEqual([['approval', 'rejected', null], ['decision', 'Blue', null], ['rule', 'rejected', null]]);
    expect(first.answers.every(row => Number.isFinite(Date.parse(row.at)))).toBe(true);
    const claim = join(root, 'graph-runs', 'a-graph', 'run.json.1.decision.json');
    writeFileSync(claim, JSON.stringify({ decidedBy: 'pwa:bearer-match', decidedAt: '2026-10-04T12:00:00Z', nodeId: 'ask', decision: 'approved', choice: '' }));
    expect((await handleDecisions(request(), deps)).status).toBe(503);
    writeFileSync(claim, '{broken');
    expect((await handleDecisions(request(), deps)).status).toBe(503);
    expect((await handleDecisions(request(), { ...deps, ownerProof: () => false })).status).toBe(403);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a paired device decision retains its device in owner history after reload', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-device-'));
  try {
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => new Date('2026-10-04T12:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    ledger.raise({ title: 'Scope', category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'Narrow', consequence: 'Narrow' }, { key: 'b', label: 'Wide', consequence: 'Wide' }], recommendation: { option: 'a', why: 'Less' }, raisedBy: { agent: 'OP' } });
    const sources = createElanousSources({ root, configDir: root, ledger, approvals: async () => Response.json({ items: [] }), runner: { store: { list: () => [], onNews: () => () => {} } } } as unknown as Parameters<typeof createElanousSources>[0]);
    const ask = (await sources.asks()).find(row => row.title === 'Scope');
    expect(ask).toBeDefined();
    expect(await sources.answer(ask!, true, 'fold-1')).toBe('done');
    ledger.raise({ title: 'Scope on tablet', category: 'scope', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'Narrow', consequence: 'Narrow' }, { key: 'b', label: 'Wide', consequence: 'Wide' }], recommendation: { option: 'a', why: 'Less' }, raisedBy: { agent: 'OP' } });
    const tabletAsk = (await sources.asks()).find(row => row.title === 'Scope on tablet');
    expect(tabletAsk).toBeDefined();
    expect(await sources.answer(tabletAsk!, true, 'tablet-2')).toBe('done');
    expect(await sources.answer(ask!, true, 'tablet-2')).not.toBe('done');
    const reopened = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const response = await handleDecisions(request(), { ledger: reopened, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await response.json() as { answers: Array<{ kind: string; outcome: string; device: string | null; at: string }> };
    expect(body.answers.map(row => [row.kind, row.outcome, row.device, row.at]).sort()).toEqual([
      ['decision', 'Narrow', 'fold-1', '2026-10-04T12:00:00.000Z'],
      ['decision', 'Narrow', 'tablet-2', '2026-10-04T12:00:00.000Z'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('history crosses the legacy display cap without leaking between instances or credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-cap-'));
  try {
    const left = join(root, 'account-a');
    const right = join(root, 'account-b');
    const ledger = new DecisionLedger({ stateDir: join(left, 'decisions'), now: () => new Date('2026-10-04T12:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const deps = { ledger, historyRoot: left, authorize: () => true, ownerProof: () => true, federation: true, signer: null };
    const initial = await (await handleDecisions(request(), deps)).json() as { decisions: unknown[]; answers: unknown[] };
    expect(initial).toMatchObject({ decisions: [], answers: [] });
    for (let index = 0; index < 101; index++) {
      const card = ledger.raise({ title: `Choice ${index}`, category: 'other', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'Blue', consequence: 'Blue' }, { key: 'b', label: 'Red', consequence: 'Red' }], recommendation: { skipped: true, reason: 'owner' }, raisedBy: { agent: 'OP' } });
      const res = await handleDecisions(new Request(`http://local/v1/decisions/${card.id}/decide`, { method: 'POST', body: JSON.stringify({ choice: 'a', deviceId: 'spoofed' }) }), { ...deps, authenticatedDeviceId: index % 2 ? 'tablet' : 'phone' });
      expect(res.status).toBe(200);
    }
    const body = await (await handleDecisions(request(), deps)).json() as { decisions: unknown[]; answers: Array<{ device: string; outcome: string }> };
    expect(body.decisions).toHaveLength(100);
    expect(body.answers).toHaveLength(101);
    expect(body.answers.filter(row => row.device === 'phone' && row.outcome === 'Blue')).toHaveLength(51);
    expect(body.answers.filter(row => row.device === 'tablet' && row.outcome === 'Blue')).toHaveLength(50);
    expect(body.answers.some(row => row.device === 'spoofed')).toBe(false);
    const other = new DecisionLedger({ stateDir: join(right, 'decisions') });
    const otherBody = await (await handleDecisions(request(), { ...deps, ledger: other, historyRoot: right })).json() as { answers: unknown[] };
    expect(otherBody.answers).toEqual([]);
    expect((await handleDecisions(request(), { ...deps, ownerProof: () => false })).status).toBe(403);
    expect((await handleDecisions(request(), { ...deps, authorize: () => false })).status).toBe(401);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('expired irreversible confirmations do not become recorded answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-expiry-'));
  try {
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => new Date('2026-10-04T12:00:00Z'), resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    let now = Date.parse('2026-10-04T12:00:00Z');
    const deps = { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true, signer: null, now: () => now };
    for (const [label, offset, expected] of [['before', -1, 200], ['at', 0, 409], ['after', 1, 409]] as const) {
      now = Date.parse('2026-10-04T12:00:00Z');
      const card = ledger.raise({ title: label, category: 'money', scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'Proceed', consequence: 'Proceed' }, { key: 'b', label: 'Stop', consequence: 'Stop' }], recommendation: { skipped: true, reason: 'owner' }, raisedBy: { agent: 'OP' } });
      const post = (body: object) => handleDecisions(new Request(`http://local/v1/decisions/${card.id}/decide`, { method: 'POST', body: JSON.stringify(body) }), deps);
      const first = await post({ choice: 'a' });
      expect(first.status).toBe(428);
      const { confirmToken, expiresAt } = await first.json() as { confirmToken: string; expiresAt: string };
      now = Date.parse(expiresAt) + offset;
      expect((await post({ choice: 'a', confirmToken })).status).toBe(expected);
    }
    const body = await (await handleDecisions(request(), deps)).json() as { answers: Array<{ title: string; outcome: string }> };
    expect(body.answers.map(row => [row.title, row.outcome])).toEqual([['before', 'Proceed']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ACP timeout, cancellation and thrown response remain failures without blocking later requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-timeout-'));
  const previous = getApprovalJourneyLedger();
  try {
    const ledger = new ApprovalJourneyLedger({ dir: root });
    installApprovalJourneyLedger(ledger);
    const policy = createAcpSessionApprovalPolicy();
    const request = { toolCallId: '1', toolName: 'Write' };
    expect(await policy.resolve('a', request, async () => 'timeout')).toEqual({ allowed: false, reason: 'timeout' });
    expect(await policy.resolve('a', request, async () => 'cancelled')).toEqual({ allowed: false, reason: 'cancelled' });
    expect(await policy.resolve('a', request, async () => { throw new Error('unavailable'); })).toEqual({ allowed: false, reason: 'error' });
    expect(await policy.resolve('b', request, async () => 'allow-once')).toEqual({ allowed: true });
    expect(ledger.list().filter(row => row.type !== 'approval.requested').map(row => [row.type, row.outcome])).toEqual([
      ['approval.unanswered', 'timeout'], ['approval.unanswered', 'cancelled'], ['approval.approved', 'allow-once'],
    ]);
  } finally { installApprovalJourneyLedger(previous); rmSync(root, { recursive: true, force: true }); }
});

test('ACP answers join the owner list after the audit ledger is reopened', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-acp-list-'));
  const previous = getApprovalJourneyLedger();
  try {
    installApprovalJourneyLedger(new ApprovalJourneyLedger({ dir: join(root, 'approval-audit') }));
    const policy = createAcpSessionApprovalPolicy();
    expect(await policy.resolve('session-a', { toolCallId: 'a', toolName: 'Write' }, async () => 'allow-once')).toEqual({ allowed: true });
    expect(await policy.resolve('session-b', { toolCallId: 'b', toolName: 'Bash' }, async () => 'deny-once')).toEqual({ allowed: false, reason: 'rejected' });
    expect(await policy.resolve('session-c', { toolCallId: 'c', toolName: 'Write' }, async () => 'timeout')).toEqual({ allowed: false, reason: 'timeout' });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const response = await handleDecisions(request(), { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    expect(response.status).toBe(200);
    const body = await response.json() as { answers: Array<{ kind: string; outcome: string; device: string | null; at: string }> };
    expect(body.answers.map(row => [row.kind, row.outcome, row.device]).sort()).toEqual([['approval', 'allow-once', null], ['approval', 'deny-once', null]]);
    expect(body.answers.every(row => Number.isFinite(Date.parse(row.at)))).toBe(true);
    writeFileSync(join(root, 'approval-audit', 'approvals.jsonl'), '{broken\\n');
    expect((await handleDecisions(request(), { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true })).status).toBe(503);
  } finally { installApprovalJourneyLedger(previous); rmSync(root, { recursive: true, force: true }); }
});

test('ACP without an injected ledger writes to the current instance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-acp-default-'));
  const previous = getApprovalJourneyLedger();
  const previousRoot = getElanousConfigDirOverride();
  try {
    setElanousConfigDir(root);
    installApprovalJourneyLedger(null);
    const policy = createAcpSessionApprovalPolicy();
    expect(await policy.resolve('session-a', { toolCallId: 'a', toolName: 'Write' }, async () => 'deny-once')).toEqual({ allowed: false, reason: 'rejected' });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const result = await handleDecisions(request(), { ledger, historyRoot: root, authorize: () => true, ownerProof: () => true, federation: true });
    const body = await result.json() as { answers: Array<{ outcome: string }> };
    expect(result.status).toBe(200);
    expect(body.answers.map(row => row.outcome)).toEqual(['deny-once']);
  } finally {
    installApprovalJourneyLedger(previous);
    if (previousRoot) setElanousConfigDir(previousRoot); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('ACP cannot grant an answer whose audit write fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-acp-write-'));
  const previous = getApprovalJourneyLedger();
  try {
    const ledger = new ApprovalJourneyLedger({ dir: root });
    ledger.append = () => { throw new Error('disk unavailable'); };
    installApprovalJourneyLedger(ledger);
    const policy = createAcpSessionApprovalPolicy();
    expect(await policy.resolve('session-a', { toolCallId: 'a', toolName: 'Write' }, async () => 'allow-once')).toEqual({ allowed: false, reason: 'error' });
  } finally { installApprovalJourneyLedger(previous); rmSync(root, { recursive: true, force: true }); }
});

test('empty and unknown ACP answers do not approve or claim a rejection', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-empty-'));
  const previous = getApprovalJourneyLedger();
  try {
    const ledger = new ApprovalJourneyLedger({ dir: root });
    installApprovalJourneyLedger(ledger);
    const policy = createAcpSessionApprovalPolicy();
    for (const [index, answer] of ['choice:', 'choice:  ', 'unknown', ''].entries()) {
      const result = await policy.resolve(`session-${index}`, { toolCallId: `call-${index}`, toolName: 'Write' }, async () => answer as never);
      expect(result).toEqual({ allowed: false, reason: 'error' });
    }
    expect(ledger.list().filter(row => row.type !== 'approval.requested').map(row => [row.type, row.outcome])).toEqual([
      ['approval.unanswered', 'choice:'], ['approval.unanswered', 'choice:  '], ['approval.unanswered', 'unknown'], ['approval.unanswered', ''],
    ]);
  } finally { installApprovalJourneyLedger(previous); rmSync(root, { recursive: true, force: true }); }
});

test('interruption before or after publishing a claim leaves one recoverable answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-cut-'));
  try {
    for (const mode of ['before', 'after']) {
      const graph = `cut-${mode}`;
      const dir = join(root, 'graph-runs', graph); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ graphId: graph, runId: 'run', status: 'awaiting-approval', path: ['ask'], nodes: [], executed: 0, input: { version: '0.3.30' }, pending: { nodeId: 'ask', message: 'Proceed?', since: '2026-09-29T00:00:00Z', inputSha256: pin } }));
      const code = `import { mock } from 'bun:test';
        const fs = await import('node:fs');
        const realLink = fs.linkSync;
        mock.module('node:fs', () => ({ ...fs, linkSync: (from, to) => { if (process.env.MODE === 'after') realLink(from, to); process.exit(71); } }));
        const { handleGraphApprovals } = await import('./src/nexus/api/graph-approvals.ts');
        await handleGraphApprovals(new Request('http://local/v1/graph-approvals/' + process.env.GRAPH + '/run', {method:'POST', body:JSON.stringify({decision:'rejected'})}), {root:process.env.TEST_ROOT, authorize:()=>true, authReason:()=> 'bearer-match'});`;
      const child = Bun.spawn([process.execPath, '-e', code], { env: { ...process.env, TEST_ROOT: root, GRAPH: graph, MODE: mode }, stdout: 'pipe', stderr: 'pipe' });
      const exit = await child.exited;
      const error = await new Response(child.stderr).text();
      expect({ exit, error }).toEqual({ exit: 71, error: '' });
      const retry = await handleGraphApprovals(new Request(`http://local/v1/graph-approvals/${graph}/run`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) }), { root, authorize: () => true, authReason: () => 'bearer-match' });
      expect(retry.status).toBe(mode === 'before' ? 200 : 409);
    }
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const response = await handleDecisions(request(), { ledger, authorize: () => true, ownerProof: () => true, federation: true, historyRoot: root });
    expect(response.status).toBe(200);
    const body = await response.json() as { answers: Array<{ kind: string; outcome: string }> };
    expect(body.answers.map(row => [row.kind, row.outcome])).toEqual([['approval', 'rejected'], ['approval', 'rejected']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);

test('two processes answering one visit leave one recorded owner answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'answer-race-'));
  try {
    const dir = join(root, 'graph-runs', 'race');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ graphId: 'race', runId: 'run', status: 'awaiting-approval', path: ['ask'], nodes: [], executed: 0, input: { version: '0.3.30' }, pending: { nodeId: 'ask', message: 'Proceed?', since: '2026-09-29T00:00:00Z', inputSha256: pin } }));
    const code = `import { handleGraphApprovals } from './src/nexus/api/graph-approvals.ts';
      const r = await handleGraphApprovals(new Request('http://local/v1/graph-approvals/race/run', {method:'POST', body:JSON.stringify({decision:'rejected'})}), {root:process.env.TEST_ROOT, authorize:()=>true, authReason:()=> 'bearer-match'});
      console.log(r.status);`;
    const start = () => Bun.spawn([process.execPath, '-e', code], { env: { ...process.env, TEST_ROOT: root }, stdout: 'pipe', stderr: 'pipe' });
    const children = [start(), start()];
    const results = await Promise.all(children.map(async child => ({ code: await child.exited, output: await new Response(child.stdout).text(), error: await new Response(child.stderr).text() })));
    expect(results.map(result => [result.code, result.output.trim()]).sort()).toEqual([[0, '200'], [0, '409']]);
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions') });
    const response = await handleDecisions(request(), { ledger, authorize: () => true, ownerProof: () => true, federation: true, historyRoot: root });
    expect(response.status).toBe(200);
    const body = await response.json() as { answers: Array<{ kind: string; outcome: string }> };
    expect(body.answers.map(row => [row.kind, row.outcome])).toEqual([['approval', 'rejected']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);
