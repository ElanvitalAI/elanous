import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { finish, isInfraOutcome, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48676', title: 'Measured pregate room wins over unmeasured fallback',
  async run(ctx) {
    // The runner's universe may be under ~/.elanous, where test ledger writes are refused.
    const root = mkdtempSync(join(process.platform === 'win32' ? require('node:os').tmpdir() : '/tmp', 'corefix-48676-'));
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'absent'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
    const now = Date.now();
    try {
      Object.assign(process.env, env);
      for (const [host, load1] of [['unknown', 0.1], ['minih', 0.1], ['measured', 10]] as const) {
        recordWorldEvents([{ event: 'world-actor', at: new Date(now).toISOString(), by: 'loop:guardian', actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES', meta: { roles: ['gate'], health: 'healthy', registryHealth: 'ready', ncpu: 32, load1, memAvailGb: 123, factsAt: new Date(now).toISOString() } } }], env.RESOURCE_FACTS_LEDGER);
      }
      resetResourceFactsCache();
      const store = liveDeskStore(root);
      const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr: '48519', head: 'a'.repeat(40) } }, now).job;
      const desk = liveDispatch(root, now, { room: () => [{ host: 'unknown', free: 1 }, { host: 'measured', free: 1, tscSlots: 1 }], launch: () => 1 });
      const events = readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const placement = events.find(e => e.ev === 'placement' && e.kind === 'pregate-light');
      const chosen = desk.launched[0]?.host ?? null;
      const stored = store.read(job.key)?.host ?? null;
      const failures: string[] = [];
      if (chosen !== 'measured') failures.push(`C1: measured host was not chosen: expected measured, observed ${chosen}`);
      if (stored !== 'measured') failures.push(`U1: real desk did not persist measured host: expected measured, observed ${stored}`);
      if (placement?.chosen !== 'unknown') failures.push(`placement: expected real placement to rank unknown first, observed ${placement?.chosen ?? null}`);
      for (const [pr, count] of [['48519', 3], ['48090', 2]] as const) {
        const observed: string[] = [];
        for (let i = 0; i < count; i++) {
          const repeatRoot = join(root, `repeat-${pr}-${i}`);
          const repeatStore = liveDeskStore(repeatRoot);
          const repeatJob = submit(repeatStore, loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr, head: 'c'.repeat(40) } }, now).job;
          const report = liveDispatch(repeatRoot, now, { room: () => [{ host: 'minih', free: 1, tscSlots: 0, memAvailGb: 8 }, { host: 'measured', free: 1, tscSlots: 1 }], launch: () => 1 });
          observed.push(`${report.launched[0]?.host ?? 'none'}/${repeatStore.read(repeatJob.key)?.host ?? 'none'}`);
        }
        const expected = Array(count).fill('measured/measured').join(',');
        if (observed.join(',') !== expected) failures.push(`U1: PR ${pr} low-memory minih repetitions were misplaced: expected ${expected}, observed ${observed.join(',')}`);
      }
      const edgeRoot = join(root, 'edge');
      const edgeStore = liveDeskStore(edgeRoot);
      const edgeJob = submit(edgeStore, loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr: '48090', head: 'b'.repeat(40) } }, now).job;
      liveDispatch(edgeRoot, now, { room: () => [{ host: 'minih', free: 1 }], launch: () => 1 });
      const running = edgeStore.read(edgeJob.key)!;
      const raw = 'TSC_SLOT refused kind=affected reason=no-free-slot why="insufficient memory" waited=601s';
      const payload = { head: 'b'.repeat(40), grade: 'L2', focused: ['src/a.test.ts'], steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 1 }], focusedRaw: '1 pass', changedTscRaw: raw, failure: 'changed-tsc', failureTail: raw };
      const outcome = runPregateLightJob(running, { stateRoot: edgeRoot, seatState: edgeRoot, timeoutMs: 1000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
      if ('busy' in outcome) failures.push(`E1: 601s memory timeout classification was wrong: expected infra, observed busy`);
      else {
        finish(edgeStore, edgeJob.key, running.attempt, outcome, now + 1000);
        const failed = edgeStore.read(edgeJob.key)!;
        mkdirSync(edgeRoot, { recursive: true });
        const source = join(edgeRoot, 'check.ts');
        writeFileSync(source, 'const checked: number = 1;\n');
        let compiled: number | null = null;
        let compileHost: string | undefined;
        const retry = liveDispatch(edgeRoot, now + 2000, { room: () => [{ host: 'minih', free: 1, tscSlots: 0, memAvailGb: 8 }, { host: 'measured', free: 1, tscSlots: 1 }], launch: job => {
          compileHost = job.host;
          compiled = spawnSync(resolve(import.meta.dir, '../../../../node_modules/.bin/tsc'), ['--noEmit', '--skipLibCheck', '--types', 'node', source], { timeout: 30000 }).status;
          return 1;
        } });
        const red = existsSync(join(edgeRoot, 'RES', 'evidence', 'PREGATE-RED', `48090-${'b'.repeat(12)}-minih`));
        const retryHost = retry.launched[0]?.host ?? null;
        if (!isInfraOutcome(failed) || red || retryHost !== 'measured') failures.push(`E1: 601s memory timeout was not reclassified and moved: expected infra/no RED/measured, observed ${isInfraOutcome(failed)}/RED=${red}/${retryHost}`);
        if (compileHost !== 'measured' || compiled !== 0) failures.push(`U1: reallocated tsc did not execute successfully: expected measured/exit 0, observed ${compileHost ?? 'none'}/exit ${compiled}`);
      }
      ctx.recorder.event('dispatch', { chosen, stored, placement });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally {
      for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      resetResourceFactsCache();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
