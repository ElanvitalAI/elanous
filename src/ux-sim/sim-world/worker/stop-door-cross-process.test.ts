import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { requestStop } from '../../../agent/stop-request.js';

test('records not-found for worker:w1 while another process owns w1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stop-cross-process-'));
  const ledger = join(dir, 'stop.jsonl');
  const previous = process.env.ELANOUS_STOP_LEDGER;
  process.env.ELANOUS_STOP_LEDGER = ledger;
  const storeUrl = pathToFileURL(resolve(import.meta.dir, '../../../nexus/worker-registry/store.ts')).href;
  const workerUrl = pathToFileURL(resolve(import.meta.dir, '../../../shell-primitive/script-worker.ts')).href;
  const registryUrl = pathToFileURL(resolve(import.meta.dir, '../../../els/worker-registry.ts')).href;
  const child = spawn(process.execPath, ['-e', `
    import { readFileSync } from 'node:fs';
    import { WorkerRegistryStore } from ${JSON.stringify(storeUrl)};
    import { startScriptWorker } from ${JSON.stringify(workerUrl)};
    import { createUnifiedWorkerRegistry } from ${JSON.stringify(registryUrl)};
    const store = new WorkerRegistryStore(process.env.TEST_WORKER_DB);
    const tabs = createUnifiedWorkerRegistry();
    const worker = startScriptWorker({ workerId: 'w1', command: process.execPath,
      args: ['-e', 'console.log("worker-ready"); setInterval(() => {}, 1000)'],
      cwd: process.env.TEST_WORKER_DIR, owner: 'process-b', registry: store, elsRegistry: tabs });
    const timer = setInterval(() => {
      const obs = worker.observe();
      if (obs.state !== 'working') { console.error(JSON.stringify(obs)); process.exit(1); }
      if (!obs.stdout.includes('worker-ready')) return;
      clearInterval(timer);
      const row = store.getWorker('w1');
      console.log(JSON.stringify({ id: row.id, owner: row.owner, pid: process.pid, workerPid: obs.pid, state: obs.state, ledger: process.env.ELANOUS_STOP_LEDGER }));
    }, 20);
    process.stdin.resume();
    process.stdin.once('data', () => console.log(JSON.stringify({ ledgerRow: JSON.parse(readFileSync(process.env.ELANOUS_STOP_LEDGER, 'utf8')) })));
    process.stdin.once('end', async () => { await worker.stop('test cleanup'); tabs.dispose(); store.close(); });
  `], { env: { ...process.env, TEST_WORKER_DB: join(dir, 'workers.sqlite'), TEST_WORKER_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  try {
    const ready = await new Promise<string>((resolveReady, reject) => {
      const timeout = setTimeout(() => reject(new Error(`child readiness timeout: ${stderr}`)), 10000);
      lines.once('line', (line) => { clearTimeout(timeout); resolveReady(line); });
      child.once('error', (error) => { clearTimeout(timeout); reject(error); });
      child.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`child exited before readiness: ${code} ${stderr}`)); });
    });
    const info = JSON.parse(ready) as { id: string; owner: string; pid: number; workerPid: number; state: string; ledger: string };
    console.log(`worker=${ready}`);
    expect(info.id).toBe('w1');
    expect(info.state).toBe('working');
    expect(info.workerPid).toBeGreaterThan(0);
    process.kill(info.workerPid, 0);
    expect(info.owner).toBe('process-b');
    expect(info.pid).toBe(child.pid!);
    expect(info.ledger).toBe(ledger);
    expect(info.pid).not.toBe(process.pid);
    expect(child.exitCode).toBeNull();
    process.kill(info.pid, 0);
    const request = { who: 'test:process-a', target: 'worker:w1', reason: 'cross-process reproduction' };
    const result = await requestStop(request);
    const raw = readFileSync(ledger, 'utf8');
    const rows = raw.trim().split('\n');
    console.log(`request=${JSON.stringify(request)} result=${JSON.stringify(result)}`);
    console.log(`ledger=${raw.trimEnd()}`);
    expect(result.target).toEqual({ kind: 'agent', id: 'worker:w1', target: 'agent:worker:w1' });
    expect(result.outcome.stopped).toBe(false);
    expect(result.outcome.refused).toBe('not-found');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!)).toEqual(result.row);
    expect(JSON.parse(rows[0]!)).toMatchObject({ who: request.who, target: 'agent:worker:w1', kind: 'agent', reason: request.reason, stopped: false, refused: 'not-found' });
    const childRow = new Promise<string>((resolveRow, reject) => {
      const timeout = setTimeout(() => reject(new Error(`child ledger read timeout: ${stderr}`)), 5000);
      lines.once('line', (line) => { clearTimeout(timeout); resolveRow(line); });
      child.once('exit', () => { clearTimeout(timeout); reject(new Error(`child exited before ledger read: ${stderr}`)); });
    });
    child.stdin.write('read ledger\n');
    expect(JSON.parse(await childRow)).toEqual({ ledgerRow: JSON.parse(rows[0]!) });
    expect(child.exitCode).toBeNull();
    process.kill(info.pid, 0);
    process.kill(info.workerPid, 0);
  } finally {
    lines.close();
    child.stdin.end();
    await new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
      child.once('exit', () => { clearTimeout(timeout); done(); });
    });
    if (previous === undefined) delete process.env.ELANOUS_STOP_LEDGER;
    else process.env.ELANOUS_STOP_LEDGER = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
