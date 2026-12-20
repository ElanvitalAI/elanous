import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish, isInfraOutcome, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, pregateTscRoom, pregateUnmeasuredWhy, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PREGATE-HOST-PICK-IGNORES-TSC-MEM';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Pregate routes around RAM pressure and relocates an unmeasured attempt',
  async run(ctx) {
    const pack = new URL(`../../worlds/packs/supervisors/${id}.yaml`, import.meta.url);
    const { fixture } = Bun.YAML.parse(readFileSync(pack, 'utf8')) as { fixture: { hosts: [string, string, string] } };
    const [short, fit, spare] = fixture.hosts;
    const dir = mkdtempSync(join(ctx.universeRoot, 'pregate-'));
    const now = Date.now();
    const store = fileDeskStore(dir, () => now);
    const kinds = loadJobKinds();
    const { slots } = loadTscRadiusPolicy();
    const floor = slots.memReserveGb + slots.gb.affected;
    const fact = (host: string, memAvailGb: number) => ({ host, memAvailGb, loadAt: new Date(now).toISOString() });
    const facts = new Map([[short, fact(short, floor - 1)], [fit, fact(fit, floor)], [spare, fact(spare, floor)]]);
    const rows = fixture.hosts.map((host, i) => ({ host, free: fixture.hosts.length - i }));
    const launched: string[] = [];
    const tick = () => dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: id, alive: () => true, kill: () => {},
      registryHosts: () => new Set(fixture.hosts),
      room: () => pregateTscRoom(rows, facts, now, store),
      launch: job => { launched.push(job.host!); return process.pid; },
    });
    const head = 'a'.repeat(40);
    const ask = (pr: string) => submit(store, kinds, { kind: 'pregate-light', by: id, params: { pr, head } }, now).job;
    const first = ask('1');
    tick();
    assert.deepEqual(launched, [fit]);
    const steps = [{ name: 'changed-tsc', exit: 1 }];
    const raw = `TSC_SLOT refused kind=affected owner=pregate:head reason=no-free-slot why="mem available 0 GB" waited=${slots.waitSec + 1}s`;
    const payload = { head, steps, failure: 'changed-tsc', changedTscRaw: raw };
    const outcome = runPregateLightJob(store.read(first.key)!, {
      stateRoot: dir, seatState: dir, timeoutMs: slots.waitSec * 1000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
    });
    assert(!('busy' in outcome));
    assert(isInfraOutcome(finish(store, first.key, first.attempt, outcome, now)!));
    tick();
    assert.deepEqual(launched, [fit, spare]);
    assert.equal(store.read(first.key)?.infraAttempts, 1);
    assert.equal(pregateUnmeasuredWhy(steps, 'changed-tsc', raw + '\nerror TS2322: mismatch', null), null);
    assert.match(pregateUnmeasuredWhy(steps, 'changed-tsc', raw.replace('no-free-slot', 'never-fits'), null) ?? '', /never-fits/);

    facts.set(fit, fact(fit, 0));
    facts.set(spare, fact(spare, 0));
    const pending = ask('2');
    tick();
    assert.equal(store.read(pending.key)?.status, 'queued');
    facts.set(fit, fact(fit, floor));
    ask('3');
    tick();
    assert.deepEqual(launched, [fit, spare, fit]);
    // A stale reading cannot starve the queue or outrank confirmed room.
    facts.set(short, { ...fact(short, 0), loadAt: new Date(0).toISOString() });
    tick();
    assert.equal(launched.at(-1), fit);
    facts.delete(short);
    facts.set(fit, fact(fit, 0));
    ask('4');
    tick();
    assert.equal(launched.at(-1), short);
    ctx.recorder.event('pregate-memory', { launched, floor, refusal: outcome.why });
    return { ok: true };
  },
}];
