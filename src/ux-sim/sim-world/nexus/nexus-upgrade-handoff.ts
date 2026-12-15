import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { superviseTrainServe } from '../../../land-graph/train/upgrade-handoff.js';
import type { SimWorldScenario } from '../types.js';

const id = 'NEXUS-UPGRADE-HANDOFF';
const pack = new URL('../../worlds/packs/nexus/nexus-upgrade-handoff.yaml', import.meta.url);
const { fixture } = Bun.YAML.parse(readFileSync(pack, 'utf8')) as {
  fixture: {
    incumbent: string; successor: string; job: number;
    startupTimeoutMs: number; handoffTimeoutMs: number; pollMs: number;
    admission: string; gate: string; drain: string; lock: string; versions: string; entry: string;
  };
};

// Real child IPC drives the supervisor; readiness and work completion are
// synthetic so the scenario never starts a service or uses an operating queue.
export async function runWorker(identity: string) {
  const [, , configFlag, root, mode, jobArg] = process.argv;
  assert.equal(configFlag, '--config-dir');
  assert.ok(root);
  const job = Number(jobArg);
  const upgrade = { from: fixture.incumbent, to: fixture.successor };
  const prepare = { kind: 'prepare', upgrade, versionDir: upgrade.to };
  const location = (name: string) => join(root, name);
  const send = (message: object) => process.send!(message);
  const offer = (ready: boolean) => send({
    kind: 'retiring', transfer: { ...upgrade, releasedAt: Date.now(), reserved: { files: [], prs: ready ? [job] : [] } },
  });
  const watchdog = setTimeout(() => process.exit(1), fixture.startupTimeoutMs + fixture.handoffTimeoutMs);
  watchdog.unref();
  process.on('message', raw => {
    const message = raw as { kind: string; transfer: { reserved: { prs: number[] } } };
    switch (message.kind) {
      case 'start':
        if (identity === upgrade.to) {
          const admission = location(fixture.admission);
          if (!existsSync(admission)) writeFileSync(admission, JSON.stringify(message.transfer.reserved.prs));
          send({ kind: 'started' });
        } else if (mode === 'steady') {
          process.exit(0);
        } else {
          send(prepare);
          offer(false);
          // The supervisor answers this second prepare only after processing
          // the premature offer. Its reply lets the successor announce ready.
          send(prepare);
        }
        break;
      case 'retry':
        writeFileSync(location(fixture.gate), '');
        break;
      case 'retire':
        offer(true);
        break;
      case 'commit':
        writeFileSync(location(fixture.drain), String(job));
        process.exit(0);
        break;
      case 'released':
        process.exit(0);
    }
  });
  if (identity === upgrade.to) {
    while (!existsSync(location(fixture.gate))) await Bun.sleep(fixture.pollMs);
  }
  send({ kind: 'ready', identity });
}

export async function observeHandoff(root: string, mode: 'upgrade' | 'steady', seed: number,
  ledger: (row: Record<string, unknown>) => void = () => {}) {
  const versions = join(root, fixture.versions);
  const job = fixture.job + seed;
  for (const identity of [fixture.incumbent, fixture.successor]) {
    const entry = join(versions, identity, fixture.entry);
    mkdirSync(dirname(entry), { recursive: true });
    const moduleUrl = pathToFileURL(import.meta.path).href;
    writeFileSync(entry, `import { runWorker } from ${JSON.stringify(moduleUrl)}; await runWorker(${JSON.stringify(identity)});`);
  }
  const rows: Record<string, unknown>[] = [];
  const exitCode = await superviseTrainServe({
    lock: join(root, fixture.lock), versions, runningDir: fixture.incumbent, runningId: fixture.incumbent,
    startupTimeoutMs: fixture.startupTimeoutMs, handoffTimeoutMs: fixture.handoffTimeoutMs,
    preserveCleanExit: true, args: ['--config-dir', root, mode, String(job)],
    ledger: row => { rows.push(row); ledger(row); },
  });
  const read = (name: string) => {
    const path = join(root, name);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  };
  return {
    exitCode, job, admittedWithReservations: read(fixture.admission), drained: read(fixture.drain),
    ready: rows.filter(row => row.event === 'train.upgrade-worker-ready').map(row => row.identity),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A ready Nexus inherits admission while the incumbent drains',
  async run(ctx) {
    const upgrade = await observeHandoff(join(ctx.universeRoot, 'upgrade'), 'upgrade', ctx.seed,
      row => ctx.recorder.event(String(row.event), row));
    ctx.recorder.event('nexus.upgrade.observed', upgrade);
    assert.deepEqual(upgrade, { exitCode: 0, job: upgrade.job, admittedWithReservations: [upgrade.job],
      drained: upgrade.job, ready: [fixture.incumbent, fixture.successor] });
    const steady = await observeHandoff(join(ctx.universeRoot, 'steady'), 'steady', ctx.seed);
    ctx.recorder.event('nexus.steady.observed', steady);
    assert.deepEqual(steady, { exitCode: 0, job: steady.job, admittedWithReservations: null,
      drained: null, ready: [fixture.incumbent] });
    return { ok: true };
  },
}];
