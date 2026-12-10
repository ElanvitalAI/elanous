// Sidecar process driver for SIDECAR-RAIL-RESPAWN (GOAL-SIDECAR-RAIL-RESPAWN-PROOF) — runs the REAL `runInner` loop
// from `<prefix>/versions/<ver>/node_modules/elanous`, stamps `hb.build` from `liveInstallProbe(pkgRoot)`,
// performs atomic lease transactions during each sample (E1: mid-duty sample completes cleanly on SIGTERM),
// and handles SIGTERM drain without cutting active sample writes.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveInstallProbe } from '../serve-upgrade-watch/index.js';
import { runInner, type InnerPorts, type InnerState } from './inner.js';
import { heartbeatPath, homeoRoot, readJson, writeJsonAtomic } from './ledger.js';
import { loadAgentHomeostasis } from './spec.js';

const [universe, agent, pkgRoot, leaseDelayMsRaw = '0'] = process.argv.slice(2);
if (!universe || !agent || !pkgRoot) {
  console.error('usage: scene-respawn-sidecar.ts <universe> <agent> <pkgRoot> [leaseDelayMs]');
  process.exit(2);
}

const { spec, errors } = loadAgentHomeostasis(agent);
if (!spec) {
  console.error(errors.join('\n'));
  process.exit(2);
}

const probe = liveInstallProbe(pkgRoot);
const buildId = probe?.running.id ?? null;
const leaseDelayMs = Math.max(0, Number(leaseDelayMsRaw) || 0);
const fastSpec = { ...spec, inner: { ...spec.inner, sampleSec: 0.05 } };
const innerDir = join(homeoRoot(universe), 'inner');
const statePath = join(innerDir, `${agent}.state.json`);
const leasePath = join(homeoRoot(universe), `sample-lease-${agent}.json`);
const midSampleFlag = join(innerDir, `${agent}.in-sample`);

mkdirSync(innerDir, { recursive: true });
writeFileSync(join(innerDir, `${agent}.pid`), String(process.pid));

const syncPause = (ms: number): void => {
  if (ms <= 0) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* noop */ }
};

let stopping = false;
const ac = new AbortController();
const onStop = () => {
  stopping = true;
  ac.abort();
};
process.once('SIGTERM', onStop);
process.once('SIGINT', onStop);

let seq = 0;
const ports: InnerPorts = {
  now: () => new Date(),
  pid: process.pid,
  build: buildId,
  fact: () => {
    if (leaseDelayMs > 0 && seq >= 1) {
      // Signal that a mid-duty sample is in progress before finishing the atomic lease commit.
      writeFileSync(midSampleFlag, String(seq + 1));
      syncPause(leaseDelayMs);
    }
    return { atMs: Date.now(), why: 'ok' };
  },
  inbox: () => ({ depth: 0, oldestMin: 0 }),
  turn: () => null,
  proc: () => null,
  cancelTurn: () => ({ ok: true, line: 'noop' }),
  fold: () => ({ ok: true, line: 'noop' }),
  door: () => ({ ok: true, line: 'noop' }),
  readState: () => readJson<InnerState>(statePath),
  writeState: (s) => writeJsonAtomic(statePath, s),
  heartbeat: (hb) => {
    seq = hb.seq;
    // Complete the mid-duty lease commit atomically together with the heartbeat (E1).
    writeJsonAtomic(leasePath, {
      agent,
      seq: hb.seq,
      phase: 'committed',
      build: hb.build ?? null,
      pid: process.pid,
      at: hb.at,
    });
    writeJsonAtomic(heartbeatPath(universe, agent), hb);
  },
  facts: () => {},
  record: (action, why, line, at) => {
    appendFileSync(join(universe, 'inner-actions.jsonl'), `${JSON.stringify({ agent, action, why, line, at, pid: process.pid })}\n`);
  },
};

try {
  await runInner(fastSpec, ports, { stop: () => stopping, signal: ac.signal });
} finally {
  process.removeListener('SIGTERM', onStop);
  process.removeListener('SIGINT', onStop);
  writeFileSync(join(innerDir, `${agent}.${process.pid}.exited`), '1');
}
