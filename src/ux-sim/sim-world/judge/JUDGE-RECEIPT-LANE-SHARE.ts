import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-22T23:28:00.000Z');
const ROOM = 12;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'c');

/** From 12-23 08:28 KST: 57 open PRs and 171 landed ones waited for a check. Every pass placed only open ones, and 4 landed receipts came in 75 minutes. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-RECEIPT-LANE-SHARE', title: 'Landed PRs get their share of the check lane while open PRs never run out',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'lane-share'); mkdirSync(root, { recursive: true });
    const kinds = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const share = Math.floor(ROOM * kinds.kinds.get('pregate-light')!.landedShareMin!);
    const store = fileDeskStore(join(root, 'desk')), hosts = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);
    let next = 51000 + ctx.seed * 100;
    const ask = (count: number, landed: boolean, at: number) => { for (let i = 0; i < count; i++) {
      const pr = next++;
      submit(store, kinds, { kind: 'pregate-light', by: landed ? 'JUDGE-BUTLER' : 'STEWARD', params: { pr: String(pr), head: headOf(pr), ...(landed ? { merged: 'true' } : {}) } }, at);
    } };
    // One pass starts only a few jobs on a host, so passes run until the lane is full. The desk takes its own runs off the room.
    let clock = T0 + 60_000;
    const fill = () => {
      const started: string[] = [];
      for (let i = 0; i < ROOM; i++) {
        clock += 10_000;
        started.push(...dispatchOnce(store, kinds, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1,
          room: () => [{ host: hosts[0]!, free: ROOM }], registryHosts: () => new Set(hosts) }).launched.map(l => l.key));
      }
      const landed = started.filter(k => store.read(k)?.params.merged === 'true').length;
      return { landed, open: started.length - landed };
    };
    const finish = (landed: boolean) => { for (const j of store.list()) if (j.status === 'running' && (j.params.merged === 'true') === landed) store.write({ ...j, status: 'done', result: { rc: 0 } }); };

    // Landed ones asked first and wait longest. The open ones keep coming.
    ask(30, true, T0); ask(30, false, T0 + 30_000);
    const first = fill();
    // They hold their share: the slots that open PRs give back go to open PRs again.
    finish(false); ask(20, false, clock);
    const held = fill();
    // Their own slots come back to them.
    finish(true);
    const refilled = fill();
    // With no open PR left they take the whole lane.
    finish(true); finish(false);
    for (const j of store.list()) if (j.status === 'queued' && j.params.merged !== 'true') store.write({ ...j, status: 'done', result: { rc: 0 } });
    const alone = fill();
    // A lane of one or two slots: they take turns with the open ones.
    const small = (free: number, noStart: readonly number[] = []) => {
      const s2 = fileDeskStore(join(root, `small-${free}-${noStart.length}`)), order: string[] = [];
      let tries = 0;
      for (let i = 0; i < 8; i++) for (const merged of [true, false]) submit(s2, kinds, { kind: 'pregate-light', by: merged ? 'JUDGE-BUTLER' : 'STEWARD', params: { pr: String(next), head: headOf(next++), ...(merged ? { merged: 'true' } : {}) } }, T0);
      for (let i = 0; order.length < 9 && i < 20; i++) {
        clock += 10_000;
        for (const l of dispatchOnce(s2, kinds, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => (noStart.includes(tries++) ? null : 1), room: () => [{ host: hosts[0]!, free }], registryHosts: () => new Set(hosts) }).launched) order.push(s2.read(l.key)?.params.merged === 'true' ? 'L' : 'o');
        for (const j of s2.list()) if (j.status === 'running') s2.remove(j.key); // cleaned up, with its start time
      }
      return order.join('');
    };
    // The oldest landed one fits no host: the next one takes the place. A repair's own slot is kept beside the share.
    const s3 = fileDeskStore(join(root, 'stuck'));
    submit(s3, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '1', head: headOf(1), merged: 'true', failed_host: hosts[0]! } }, T0);
    submit(s3, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '2', head: headOf(2), merged: 'true' } }, T0 + 1000);
    for (let pr = 3; pr < 6; pr++) submit(s3, kinds, { kind: 'pregate-light', by: 'STEWARD', params: { pr: String(pr), head: headOf(pr) } }, T0);
    const stuck = dispatchOnce(s3, kinds, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 3 }], registryHosts: () => new Set(hosts) }).launched.map(l => s3.read(l.key)?.params.pr);
    const s4 = fileDeskStore(join(root, 'repair'));
    for (let pr = 1; pr < 9; pr++) submit(s4, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: String(pr), head: headOf(pr), merged: 'true' } }, T0);
    submit(s4, kinds, { kind: 'pr-repair', by: 'STEWARD', params: { pr: '9', head: headOf(9) } }, T0 + 1000);
    const repair = dispatchOnce(s4, kinds, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 2 * 3 }], registryHosts: () => new Set(hosts) }).launched.map(l => l.kind);
    // With a min_share of two the landed one takes one place of it, not both.
    const two = { ...kinds, kinds: new Map([...kinds.kinds].map(([id, k]) => [id, id === 'pregate-light' ? { ...k, minShare: 2 } : k])) };
    const s5 = fileDeskStore(join(root, 'min-two'));
    for (let pr = 1; pr < 9; pr++) submit(s5, two, { kind: 'pregate-light', by: 'STEWARD', params: { pr: String(pr), head: headOf(pr) } }, T0);
    for (let pr = 11; pr < 19; pr++) submit(s5, two, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: String(pr), head: headOf(pr), merged: 'true' } }, T0 + 1000);
    submit(s5, two, { kind: 'pr-repair', by: 'STEWARD', params: { pr: '9', head: headOf(9) } }, T0 + 1000);
    const minTwo = dispatchOnce(s5, two, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1, room: () => [{ host: hosts[0]!, free: 2 * 3 }], registryHosts: () => new Set(hosts) }).launched
      .map(l => l.kind !== 'pregate-light' ? 'repair' : s5.read(l.key)?.params.merged === 'true' ? 'landed' : 'open');
    const seen = { share, first, held, refilled, alone, one: small(1), two: small(2), noStart: small(1, [0, 3]), stuck, repair, minTwo };
    ctx.recorder.event('judge.receipt-lane-share', seen);
    const bad = share < 1 ? 'the policy gives landed PRs no slot'
      : first.landed !== share || first.open !== ROOM - share ? 'landed PRs did not get exactly their share of the lane'
        : held.landed !== 0 || held.open !== first.open ? 'landed PRs took more than their share'
          : refilled.landed !== share ? 'the share was not refilled'
            : alone.landed !== ROOM ? 'landed PRs alone did not take the whole lane'
              : !/^(ooL)+/.test(seen.one) || (seen.two.match(/L/g)?.length ?? 0) < 2 || (seen.two.match(/o/g)?.length ?? 0) < 4 ? 'a small lane did not take turns'
                : !seen.noStart.startsWith('oooLL') ? 'a run that never started counted as a turn'
                : !stuck.includes('2') ? 'a landed PR that fits no host kept the place of the next one'
                  : !repair.slice(0, 2).includes('pr-repair') ? "the share went before a repair's own slot"
                    : minTwo.slice(0, 2).join() !== 'landed,open' ? 'a landed PR took the whole min_share of its kind' : null;
    return bad ? { ok: false, diff: `${bad}: ${JSON.stringify(seen)}` } : { ok: true };
  },
}];
