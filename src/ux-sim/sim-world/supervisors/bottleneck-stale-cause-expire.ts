import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doctorHome } from '../../../kit/bottleneck-doctor/cycle.js';
import { decide } from '../../../kit/bottleneck-doctor/index.js';
import { brain, loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorNode, stampTick } from '../../../kit/bottleneck-doctor/node.js';
import { meterOnce, stageMeterLogPath } from '../../../kit/stage-meter/node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-STALE-CAUSE-EXPIRE',
  title: 'Completed observation calculates a fresh cause without a failure event',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = doctorHome(root);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: '2026-12-13T00:16:00.000Z', outcome: 'ongoing', cause: 'land-ratchet' }));
    const now = Date.parse('2026-12-13T09:20:00.000Z');
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), '');
    const ratchets = Array.from({ length: 4 }, (_, i) => ({ at: new Date(now - (4 - i) * 60_000).toISOString(), event: 'train.check', verdict: 'green', run: `r${i}`, train: 1, cars: [i + 1] }));
    const landings = Array.from({ length: 19 }, (_, i) => ({ at: new Date(now - (19 - i) * 60_000).toISOString(), event: 'train.landed', pr: 1000 + i, run: `l${i}`, train: 1 }));
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), [...landings, ...ratchets].sort((a, b) => a.at.localeCompare(b.at)).map(row => JSON.stringify(row)).join('\n') + '\n');
    if (ratchets.map(row => row.verdict).join(',') !== 'green,green,green,green') return simWorldFailure('four consecutive green ratchets missing');
    const gitLog = () => ({ status: 0, stdout: landings.map((row, i) => `${row.at}\0${String(i + 1).padStart(40, '0')}\0land (#${row.pr})\0\0`).join('') });
    const measured = await observe(root, now, loadDoctor(), { gitLog, idle: async () => null, jobKindZeroSuccess: async () => [], greenOutsideQueue: async () => 0, env: { NODE_ENV: 'test' }, followUps: false });
    if (measured.metrics.lands_per_hour !== 19 || measured.metrics.train_stall_min !== 0) return simWorldFailure(`incident readings expected 19 landings/hour and zero stalls, got ${measured.metrics.lands_per_hour} and ${measured.metrics.train_stall_min}`);
    // Exercise the doctor's actual observe failure path against the incident clock and
    // prior report, rather than inferring its ledger from the stage meter's ledger.
    const failureRoot = join(root, 'doctor-failure');
    const failureHome = doctorHome(failureRoot);
    mkdirSync(failureHome, { recursive: true });
    writeFileSync(join(failureHome, 'last-tick.json'), JSON.stringify({ at: '2026-12-13T00:16:00.000Z', outcome: 'ongoing', cause: 'land-ratchet' }));
    const realNow = Date.now;
    try {
      Date.now = () => now;
      try {
        await runDoctorNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: failureRoot } }, outputs: {} },
          { brain, observe: async () => { throw new Error('observation unavailable'); } }, loadDoctor());
        return simWorldFailure('failed doctor observation returned success');
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'observation unavailable') return simWorldFailure('unexpected doctor observation failure');
      }
    } finally { Date.now = realNow; }
    const failedTick = JSON.parse(readFileSync(join(failureHome, 'last-tick.json'), 'utf8'));
    if (failedTick.cause !== null || failedTick.previous !== null || failedTick.outcome !== 'unmeasured' || failedTick.degraded !== 'tick-incomplete') return simWorldFailure('failed doctor observation retained the stale cause or was not unmeasured');
    const doctorLedger = join(failureHome, 'observations.jsonl');
    const failureRows = existsSync(doctorLedger) ? readFileSync(doctorLedger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    if (failureRows.length !== 1 || failureRows[0].event !== 'observation-failure' || failureRows[0].outcome !== 'unmeasured' || failureRows[0].cause !== null) return simWorldFailure('expected exactly one unmeasured doctor observation-failure with null cause');

    // U1: a separate loaded tick enters through the production node and fails during observe.
    const loadedRoot = join(root, 'loaded-doctor');
    const loadedHome = doctorHome(loadedRoot);
    mkdirSync(loadedHome, { recursive: true });
    writeFileSync(join(loadedHome, 'last-tick.json'), JSON.stringify({ at: '2026-12-13T00:16:00.000Z', outcome: 'ongoing', cause: 'land-ratchet' }));
    let failed = false;
    try {
      Date.now = () => now;
      await runDoctorNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: loadedRoot } }, outputs: {} },
        { brain, observe: async () => { throw new Error('observe incomplete under load'); } }, loadDoctor());
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'observe incomplete under load') throw error;
      failed = true;
    } finally { Date.now = realNow; }
    if (!failed) return simWorldFailure('loaded observation expected to fail, observed success');
    const loadedTick = JSON.parse(readFileSync(join(loadedHome, 'last-tick.json'), 'utf8'));
    if (loadedTick.cause !== null || loadedTick.previous !== null || loadedTick.outcome !== 'unmeasured' || loadedTick.degraded !== 'tick-incomplete') {
      return simWorldFailure(`loaded observation expected expired cause=null previous=null outcome=unmeasured degraded=tick-incomplete; observed ${JSON.stringify(loadedTick)}`);
    }
    const loadedLedger = join(loadedHome, 'observations.jsonl');
    const loadedRows = existsSync(loadedLedger) ? readFileSync(loadedLedger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    const loadedFailures = loadedRows.filter(row => row.event === 'observation-failure');
    if (loadedFailures.length !== 1 || loadedFailures[0].cause !== null || loadedFailures[0].outcome !== 'unmeasured') {
      return simWorldFailure(`loaded observation expected one unmeasured observation-failure with cause=null; observed ${JSON.stringify(loadedFailures)}`);
    }
    // A successful retry must preserve the one failure record without appending another.
    const retry = await (async () => {
      try {
        Date.now = () => now + 1_000;
        return await runDoctorNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: loadedRoot } }, outputs: {} },
          { brain, observe: async () => measured }, loadDoctor());
      } finally { Date.now = realNow; }
    })();
    if (retry.outcome !== 'ok') return simWorldFailure('successful retry did not complete');
    const retryTick = JSON.parse(readFileSync(join(loadedHome, 'last-tick.json'), 'utf8'));
    if (retryTick.at !== '2026-12-13T09:20:01.000Z') return simWorldFailure(`retry used the wrong clock: ${retryTick.at}`);
    if (retryTick.cause !== null || retryTick.previous !== null || retryTick.outcome !== 'unmeasured' || retryTick.degraded !== 'tick-incomplete') {
      return simWorldFailure(`successful observe retry revived an expired cause: ${JSON.stringify(retryTick)}`);
    }
    const afterRetry = readFileSync(loadedLedger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    if (afterRetry.length !== 1 || afterRetry[0].event !== 'observation-failure' || afterRetry[0].cause !== null || afterRetry[0].outcome !== 'unmeasured') {
      return simWorldFailure(`successful retry changed the failure ledger: ${JSON.stringify(afterRetry)}`);
    }
    stampTick(root, now, configForExpiry());
    const expired = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    if (expired.cause !== null || expired.previous !== null || expired.outcome !== 'unmeasured') return simWorldFailure('nine-hour-old land-ratchet cause was not expired');
    const facts = { at: now, metrics: { lands_per_hour: 19, greens_per_hour: 30, green_receipts_per_hour: 30, train_stall_min: 0,
      'target:lands_per_hour': 50, 'target:greens_per_hour': 10 }, overloadedHosts: [], throughputAt: new Date(now).toISOString(),
      risk: { at: new Date(now).toISOString(), schema: 'risk-phase@1' as const, phase: 'test', sources: {} } };
    const config = loadDoctor();
    const result = await runDoctorNode({ nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } }, outputs: {} },
      { brain, observe: async () => facts }, config);
    if (result.outcome !== 'ok' || !('facts' in result) || !result.facts) return simWorldFailure('observation did not complete');
    const ranked = decide(result.facts, config.policy, config.risk, config.targets, config.owners);
    if (ranked.candidates[0]?.cause_key !== 'lands_per_hour') return simWorldFailure(`expected fresh lands_per_hour cause; got ${ranked.candidates[0]?.cause_key}`);
    const ledger = join(home, 'observations.jsonl');
    const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    if (rows.filter(row => row.event === 'observation-failure').length !== 0) return simWorldFailure('completed observation recorded a failure');
    const meterModule = join(import.meta.dir, '../../../kit/stage-meter/node.ts');
    const script = `await import(${JSON.stringify(join(import.meta.dir, '../../../kit/resource-facts/get.ts'))}); const { meterOnce } = await import(${JSON.stringify(meterModule)}); await meterOnce(process.argv[1], Date.now(), { observe: async () => { console.log('observing'); return await new Promise(() => {}); } });`;
    const child = Bun.spawn([process.execPath, '-e', script, root], { stdout: 'pipe', stderr: 'pipe' });
    try {
      const ready = await child.stdout.getReader().read();
      if (!new TextDecoder().decode(ready.value).includes('observing')) return simWorldFailure('meter did not begin observation');
      const tick = JSON.parse(readFileSync(join(root, 'stage-meter', 'last-tick.json'), 'utf8'));
      if (tick.cause !== null || tick.outcome !== 'unmeasured') return simWorldFailure('incomplete meter tick is not unknown');
      child.kill('SIGKILL');
      await child.exited;
      await meterOnce(root, now, { observe: async () => facts });
      await meterOnce(root, now + 1, { observe: async () => ({ ...facts, at: now + 1 }) });
      const meterRows = readFileSync(stageMeterLogPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const failures = meterRows.filter(row => row.event === 'observation-failure');
      if (failures.length !== 1 || failures[0].cause !== null || failures[0].outcome !== 'unmeasured') return simWorldFailure('interrupted observation was not recorded exactly once');
    } finally { child.kill('SIGKILL'); await child.exited; }
    return { ok: true };
  },
}];

function configForExpiry(): number { return loadDoctor().policy.max_fact_age_min; }
