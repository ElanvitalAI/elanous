import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import { runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { msgStoreOf } from '../../../kit/coord-homeostasis/live.js';
import { readActiveGraphNode, stopActiveGraphNode } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { exercise } from './bottleneck-night-1207.js';

test('12-07 night: owner delivery, recovery, overload hold, eight KPI rows, and refused brains', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bottleneck-night-'));
  try {
    expect(await exercise(root)).toMatchObject({ stage: 'supply', review: 'review', droppedRows: 8, missed: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['abort', 'runner lost'] as const)('%s stops the registered tick before it writes or sends mail', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-abort-'));
  const controller = new AbortController();
  const originalPath = process.env.PATH;
  const actReady = join(root, 'act-ready');
  const releaseAct = join(root, 'release-act');
  const cosLedger = join(root, 'cos', 'prescriptions.jsonl');
  const runId = 'registered-doctor-tick';
  let run: ReturnType<typeof runGraph> | undefined;
  let runner: ReturnType<typeof Bun.spawn> | undefined;
  try {
    mkdirSync(join(root, 'cos'));
    writeFileSync(cosLedger, '');
    symlinkSync(process.execPath, join(root, 'real-bun'));
    const at = Date.parse('2026-12-07T00:36:00Z');
    writeFileSync(join(root, 'observation.json'), JSON.stringify({
      outcome: 'ok', facts: {
        at, throughputAt: new Date(at).toISOString(), overloadedHosts: [],
        metrics: { lands_per_hour: 8, 'target:lands_per_hour': 50 },
        risk: { at: new Date(at).toISOString(), phase: 'simulation', schema: 'risk-phase@1', sources: {} },
      },
    }));
    // Replace only observation and brain I/O. Pause the real act command until the test cancels the parent.
    writeFileSync(join(root, 'bun'), [
      '#!/bin/bash',
      'root="$ELANOUS_STATE_DIR"',
      'context="$ELANOUS_GRAPH_CONTEXT"',
      'if /usr/bin/grep -q \'"nodeId": "observe"\' "$context"; then exec /bin/cat "$root/observation.json"; fi',
      'if /usr/bin/grep -q \'"nodeId": "brain"\' "$context"; then echo \'{"outcome":"ok"}\'; exit 0; fi',
      'if /usr/bin/grep -q \'"nodeId": "act"\' "$context"; then',
      '  touch "$root/act-ready"',
      '  while [ ! -f "$root/release-act" ]; do sleep 0.02; done',
      'fi',
      'exec "$root/real-bun" "$@"',
    ].join('\n') + '\n', { mode: 0o755 });
    process.env.PATH = root + ':' + originalPath;
    const trigger = resolve(import.meta.dir, '../../../../graphs/triggers/bottleneck-doctor.yaml');
    const options = {
      runId, input: { vars: { stateRoot: root } }, quiet: true, routeGraphEvents: false,
      deps: { root }, pinChildUniverse: true,
    };
    if (mode === 'abort') {
      run = runGraph(trigger, { ...options, signal: controller.signal });
    } else {
      const runnerModule = resolve(import.meta.dir, '../../../graph-runner/runner.ts');
      runner = Bun.spawn([process.execPath, '-e',
        `const { runGraph } = await import(${JSON.stringify(runnerModule)});
         await runGraph(${JSON.stringify(trigger)}, ${JSON.stringify(options)});`], {
        stdout: 'ignore', stderr: 'inherit',
      });
    }
    const deadline = Date.now() + 5_000;
    const ready = () => existsSync(actReady) && readActiveGraphNode(root, 'bottleneck-doctor', runId)?.nodeId === 'act';
    while (!ready() && Date.now() < deadline) await Bun.sleep(20);
    expect(ready()).toBe(true);
    if (runner) {
      runner.kill('SIGKILL');
      await runner.exited;
      // The trigger collector uses this lookup after it detects a lost runner.
      const stopped = stopActiveGraphNode(root, 'bottleneck-doctor', runId, psProcessStartMs, START_TOLERANCE_MS);
      expect(stopped.signaled).toBe(true);
    } else {
      controller.abort();
      expect((await run)?.status).toBe('failed');
    }
    writeFileSync(releaseAct, '');
    // The detached shell must exit before the fixture could reach the real act body.
    await Bun.sleep(100);
    expect(readFileSync(cosLedger, 'utf8')).toBe('');
    expect(existsSync(msgStoreOf(root))).toBe(false);
  } finally {
    controller.abort();
    if (runner && runner.exitCode === null && runner.signalCode === null) {
      runner.kill('SIGKILL');
      await runner.exited;
    }
    if (runner) stopActiveGraphNode(root, 'bottleneck-doctor', runId, psProcessStartMs, START_TOLERANCE_MS);
    writeFileSync(releaseAct, '');
    await run?.catch(() => undefined);
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  }
}, 10_000);

test('registered graph runs the real node bodies and ignites the subscription fallback only once per cause', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-graph-'));
  try {
    const graph = resolve(import.meta.dir, '../../../../graphs/triggers/bottleneck-doctor.yaml');
    const db = openTriggerRegistry(root);
    try {
      const decl = readTriggerDecl(graph, resolve(import.meta.dir, '../../../..'));
      expect(registerTrigger(db, decl).row).toMatchObject({ stage: 'live', owner: 'COS' });
    } finally { db.close(); }
    const grades: string[] = [];
    const run = (id: string, at: number) => runGraph(graph, {
      runId: id, input: { vars: { stateRoot: root } }, quiet: true, routeGraphEvents: false,
      deps: { root, runBash: async (_command, options) => {
        const context = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
        const result = await runDoctorNode(context, {
          observe: async () => ({
            at, throughputAt: new Date(at).toISOString(), overloadedHosts: [],
            metrics: { lands_per_hour: 8, 'target:lands_per_hour': 50 },
            risk: { at: new Date(at).toISOString(), phase: 'simulation', schema: 'risk-phase@1', sources: {} },
          }),
          brain: async (_config, grade) => { grades.push(grade); return null; },
        });
        return { exitCode: 0, stderr: '', stdout: JSON.stringify(result) + '\n' };
      } },
    });
    const at = Date.parse('2026-12-07T00:36:00Z');
    const first = await run('doctor-initial', at);
    expect(first.status).toBe('done');
    expect(first.path).toEqual(['observe', 'rank', 'decide', 'brain', 'judge', 'act', 'verify', 'done']);
    const next = await run('doctor-ongoing', at + 300_000);
    expect(next.status).toBe('done');
    expect(next.path).toEqual(['observe', 'rank', 'decide', 'judge', 'act', 'verify', 'done']);
    expect((await run('doctor-first-remeasurement', at + 30 * 60_000)).path).not.toContain('human');
    expect((await run('doctor-second-remeasurement', at + 240 * 60_000)).path).toContain('human');
    expect((await run('doctor-after-handoff', at + 245 * 60_000)).path).not.toContain('human');
    const notices = readFileSync(join(root, 'loop-agents/bottleneck-doctor/notices.jsonl'), 'utf8').trim().split('\n');
    expect(notices.map(line => JSON.parse(line).to)).toEqual(['COS']);
    expect(grades).toEqual(['brain-high', 'brain-high', 'brain-base']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
