import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plainWork } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { openTriggerRegistry } from '../../loops/trigger-registry.js';
import { captainHere } from './captain-live.js';
import { hasOperatingUndoRecord } from '../undo-records/operating.js';

test('concurrent captains preserve the sealed record and never report unknown as done', async () => {
  mkdirSync(tmpdir(), { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'captain-concurrent-')); const repo = join(root, 'repo'); const dir = join(root, 'chunk'); mkdirSync(repo); mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
  const graphId = 'concurrent-trigger'; const db = openTriggerRegistry(dir);
  try {
    db.run(`INSERT INTO graph_trigger_registry (graph_id, decl_json, decl_sha, stage, registered_at, updated_at) VALUES (?, ?, 'synthetic', 'retired', '2026-01-01', '2026-01-01')`, [graphId, JSON.stringify({ graphId, file: 'synthetic.yaml' })]);
    const step = plainWork({ kind: 'trigger', do: 'Revive trigger', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'trigger revived' }], inputs: [], write: [], result: 'trigger', never: ['No irreversible action'], ask: 'Revive trigger', step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId }, undo: 'Retire trigger', undoTried: true } });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 120000 }));
    const code = `import { captainHere } from ${JSON.stringify(join(import.meta.dir, 'captain-live.ts'))}; const out = await captainHere(${JSON.stringify(dir)}, ${JSON.stringify(repo)}); console.log(JSON.stringify(out));`;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, ELANOUS_STATE_DIR: dir } }));
    const results = await Promise.all(children.map(async child => { const [out, err, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]); return { out, err, status }; }));
    const retry = await captainHere(dir, repo);
    const row = db.query('SELECT stage FROM graph_trigger_registry WHERE graph_id = ?').get(graphId);
    const book = existsSync(join(dir, 'receipts.jsonl')) ? readFileSync(join(dir, 'receipts.jsonl'), 'utf8') : '<no receipts>';
    expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! }), JSON.stringify({ results, retry, book })).toBe(true);
    expect(readFileSync(join(dir, 'undo-records', 'records.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(row, JSON.stringify({ results, retry, book })).toEqual({ stage: 'live' });
    expect(retry.done, JSON.stringify({ results, retry, book })).toBe(1);
    expect(book.split('\n').filter(line => line.includes('"settled":"effect-started"'))).toHaveLength(1);
    expect(results.every(result => result.status === 0)).toBe(true);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('default captain refuses an absent trigger without sealing a dry-run rehearsal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-absent-')); const repo = join(root, 'repo'); const dir = join(root, 'chunk'); mkdirSync(repo); mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  try {
    git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const step = plainWork({ kind: 'trigger', do: 'Revive trigger', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'trigger revived' }], inputs: [], write: [], result: 'trigger', never: ['No irreversible action'], ask: 'Revive trigger', step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId: 'absent' }, undo: { action: 'trigger.retire', params: { graphId: 'absent' } }, undoTried: true } });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 120000 }));
    const end = await captainHere(dir, repo);
    expect(end.done).toBe(0);
    expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! })).toBe(false);
    expect(end.left[0]?.why).toContain('no sealed sim record');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('a killed captain does not repeat or undo an interrupted operating effect', async () => {
  mkdirSync(tmpdir(), { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'captain-interrupted-')); const repo = join(root, 'repo'); const dir = join(root, 'chunk'); mkdirSync(repo); mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q'); writeFileSync(join(repo, 'a'), 'a'); git('add', 'a'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
  const step = plainWork({ kind: 'trigger', do: 'Revive trigger', verb: 'execute', gives: 'ops-action', done: [{ id: 'D1', text: 'trigger revived' }], inputs: [], write: [], result: 'trigger', never: ['No irreversible action'], ask: 'Revive trigger', step: { door: 'verb-execute', action: 'trigger.revive', params: { graphId: 'interrupted' }, undo: 'Retire trigger', undoTried: true } });
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, envelopes: [step] }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: Date.now() + 120000 }));
  const marker = join(root, 'effect');
  const code = `import { captainHere } from ${JSON.stringify(join(import.meta.dir, 'captain-live.ts'))}; import { writeFileSync } from 'node:fs'; await captainHere(${JSON.stringify(dir)}, ${JSON.stringify(repo)}, { now: Date.now, see: async () => new Map(), batch: async () => [], rehearsalExecuteStep: async () => ({ok:true}), undoStep: async () => ({ok:true}), executeStep: async () => { writeFileSync(${JSON.stringify(marker)}, 'started'); await new Promise(() => setInterval(() => {}, 1000)); } });`;
  const child = Bun.spawn([process.execPath, '-e', code], { stdout: 'ignore', stderr: 'pipe', env: { ...process.env, ELANOUS_STATE_DIR: dir } });
  try {
    const deadline = Date.now() + 20000;
    while (!existsSync(marker) && Date.now() < deadline && child.exitCode === null) await Bun.sleep(20);
    expect(existsSync(marker), await (child.exitCode === null ? Promise.resolve('effect never started') : new Response(child.stderr).text())).toBe(true);
    child.kill('SIGKILL'); await child.exited;
    let executions = 0, undos = 0;
    const end = await captainHere(dir, repo, { now: Date.now, see: async () => new Map(), batch: async () => [], executeStep: async () => { executions++; return { ok: true }; }, undoStep: async () => { undos++; return { ok: true }; } });
    expect(end.done).toBe(0);
    expect(end.left[0]?.why).toContain('operating effect was interrupted; inspect before retry or undo');
    expect(executions).toBe(0);
    expect(undos).toBe(0);
    expect(hasOperatingUndoRecord(dir, { ...step.step!, undo: step.step!.undo! })).toBe(true);
  } finally { if (child.exitCode === null) { child.kill('SIGKILL'); await child.exited; } rmSync(root, { recursive: true, force: true }); }
}, 60000);
