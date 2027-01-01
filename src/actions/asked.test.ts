import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shareWorld } from '../ux-sim/sim-world/nexus/share-needs-the-key.js';
import { decideGraphApproval } from '../graph-runner/runner.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { createActionAsks } from './asked.js';
import { readActions, type Action } from './list.js';

test('concurrent identical presses share one pending approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'action-asks-'));
  const world = await shareWorld(root);
  const asks = Array.from({ length: 5 }, () => createActionAsks({ root, work: () => 'work' }));
  const action: Action = { id: 'send', title: { ko: '보내기', en: 'Send' }, kind: 'send-out', run: { work: { ko: '보내기', en: 'Send' } } };
  try {
    const results = await Promise.all(asks.map((instance) => instance.ask(action, {}, 'en')));
    expect(results.map((result) => result.status)).toEqual([409, 409, 409, 409, 409]);
    expect(new Set(results.map((result) => (result.body.ask as { runId: string }).runId)).size).toBe(1);
  } finally {
    for (const instance of asks) instance.stop();
    world.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('one yes runs the action once when two workers resume it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'action-asks-resume-'));
  const before = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  const folder = join(root, 'actions');
  mkdirSync(folder);
  writeFileSync(join(folder, 'send.yaml'), 'version: action@1\nid: send\ntitle: { ko: 보내기, en: Send }\nkind: send-out\nrun:\n  work: { ko: 보내기, en: Send }\n');
  const action: Action = { id: 'send', title: { ko: '보내기', en: 'Send' }, kind: 'send-out', run: { work: { ko: '보내기', en: 'Send' } } };
  expect(readActions({ ours: folder, mine: join(root, 'none') }).actions).toEqual([action]);
  let calls = 0;
  const workers = [0, 1].map(() => createActionAsks({ root, folders: { ours: folder, mine: join(root, 'none') }, work: () => { calls += 1; return 'work'; } }));
  try {
    const result = await workers[0]!.ask(action, {}, 'en');
    const runId = (result.body.ask as { runId: string }).runId;
    decideGraphApproval('action-run', runId, 'approved', 'test', root);
    workers.forEach((worker) => worker.wake());
    await Bun.sleep(5000); // wait-reason: workers resume on the event-rule look interval
    expect(calls).toBe(1);
  } finally {
    workers.forEach((worker) => worker.stop());
    if (before === undefined) resetElanousConfigDir(); else setElanousConfigDir(before);
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('script approvals share the lock but distinguish reviewed content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'script-asks-'));
  const world = await shareWorld(root);
  const workers = [0, 1].map(() => createActionAsks({ root, work: () => 'work' }));
  const script = { id: 'script', file: 'script.sh', name: { ko: 'Script', en: 'Script' }, takes: 'none' as const, content: 'first', digest: 'first' };
  try {
    const results = await Promise.all(workers.map(worker => worker.askScript(script, {}, 'en')));
    expect(results.map(result => result.status)).toEqual([409, 409]);
    const first = (results[0]!.body.ask as { runId: string }).runId;
    expect((results[1]!.body.ask as { runId: string }).runId).toBe(first);
    const changed = await workers[0]!.askScript({ ...script, content: 'second', digest: 'second' }, {}, 'en');
    expect(changed.status).toBe(409);
    expect((changed.body.ask as { runId: string }).runId).not.toBe(first);
  } finally {
    workers.forEach(worker => worker.stop());
    world.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('separate processes share one pending approval', async () => {
  const root = mkdtempSync(join(tmpdir(), 'action-asks-process-'));
  const script = `
    import { setElanousConfigDir } from './src/elanous-config-dir.ts';
    import { createActionAsks } from './src/actions/asked.ts';
    const root = ${JSON.stringify(root)};
    setElanousConfigDir(root);
    const asks = createActionAsks({ root, work: () => 'work' });
    const action = { id: 'send', title: { ko: '보내기', en: 'Send' }, kind: 'send-out', run: { work: { ko: '보내기', en: 'Send' } } };
    try {
      const result = await asks.ask(action, {}, 'en');
      console.log('ANSWER:' + JSON.stringify({ status: result.status, runId: result.body.ask?.runId }));
    } finally { asks.stop(); }
  `;
  try {
    const processes = [1, 2].map(() => Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' }));
    const outputs = await Promise.all(processes.map(async (child) => ({
      code: await child.exited,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    })));
    expect(outputs.map((output) => output.code)).toEqual([0, 0]);
    const answers = outputs.map((output) => JSON.parse(output.stdout.split('\n').find((line) => line.startsWith('ANSWER:'))!.slice(7)) as { status: number; runId: string });
    expect(answers.map((answer) => answer.status)).toEqual([409, 409]);
    expect(answers[0]!.runId).toBeTruthy();
    expect(answers[0]!.runId).toBe(answers[1]!.runId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
