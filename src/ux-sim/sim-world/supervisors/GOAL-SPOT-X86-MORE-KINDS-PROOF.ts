// SPOT-X86-MORE-KINDS · synthetic cloud only: the real launch graph and the real offer list, with the cloud's quota answers of 12-23.
// S: 12-23 13:18 KST the only GCP kind on the buying list was c2d, at 96 of 100 CPUs, so every x86 launch was skipped while the n2 limit
//    stood at 4 of 200. The disk limit had room for three more machines (500 GB each, 1,672 GB left), and nothing looked at it before a launch.
//    E5 and E6 run the real quota step (scripts/res/spot-actuator.sh) with a stand-in `gcloud` that prints the region's limits.
// Q: does a full kind pass to the next one, and does the disk limit stop the buying before the cloud refuses it?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { demandScene } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const RATES = [['vm', 'c2d', 0.9328], ['vm', 'n2', 0.997744], ['vm', 'n2d', 0.868064], ['vm-spot', 'c2d', 0.327136], ['vm-spot', 'n2', 0.313248], ['vm-spot', 'n2d', 0.222208]]
  .map(([kind, family, usd]) => `${kind}\t${family}-standard-16\tsim\tlinux\t${usd}\n`).join(''); // not-policy: published list prices of 12-23
const ACTUATOR = resolve(import.meta.dir, '../../../../scripts/res/spot-actuator.sh');
const CPU: Record<string, number> = { c2d: 4, n2d: 16, n2: 196 }; // not-policy: CPUs left on 12-23 13:18

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-X86-MORE-KINDS-PROOF', title: 'A spot is bought only when its CPU, its disk and its place all fit, and a full kind of machine passes to the next',
  async run(ctx) {
    try {
      const { offers, spot } = loadSpotPolicy(), gcp = offers.filter(o => o.provider === 'gcp').map(o => o.id);
      const arm = offers.filter(o => o.type === 'r8g.2xlarge' && o.market === 'spot').map(o => o.id);
      const buy = async (name: string, disk: unknown, offerIds = gcp, onlyAbove = spot.first!.onlyAbove, real?: { limits: unknown[]; rates?: string }, isolatedJobs = 0) => {
        let full = false; const got = { kinds: [] as string[], why: [] as string[], isolated: [] as string[] };
        const home = join(ctx.universeRoot, `${name}-cloud`), bin = join(home, '.local/bin');
        if (real) {
          mkdirSync(bin, { recursive: true });
          for (const [file, line] of [['gcloud', `echo '${JSON.stringify({ quotas: real.limits })}'`], ['keyless', "echo 'export GCP_AUTH_MODE=legacy GCP_KEEP_ON_LABELS=elanous-keep-on'"]] as const) {
            writeFileSync(join(bin, file), `#!/bin/bash\n${line}\n`); chmodSync(join(bin, file), 0o755);
          }
        }
        const quotaStep = (offer: Record<string, unknown>) => real && full && offer.provider === 'gcp'
          ? spawnSync('bash', [ACTUATOR, 'quota', '-', JSON.stringify(offer)], { encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_GCP_KEYLESS_ENV: join(bin, 'keyless') } })
          : undefined;
        const verdict = await demandScene(`${ctx.universeRoot}/${name}`, { offerIds, rates: real?.rates ?? RATES, spotFirst: { provider: 'gcp', onlyAbove }, quotaStep, quotaOf: (offer) => {
          if (offer.provider === 'aws') return { pool: 'aws/sim', units: 8, available: 1000 }; // not-policy: fixture
          if (full && disk === undefined) return {}; // the quota step failed: no answer at all
          const family = String(offer.type).split('-')[0]!;
          return { pool: `gcp/sim/${family}`, units: 16, available: full ? CPU[family] : 1000, also: [{ pool: 'gcp/sim/disk', units: Number(offer.diskGb), available: full ? disk : 1_000_000 }] }; // not-policy: fixture
        } }, async (w, before) => {
          full = true; const seen = w.events().length;
          const d = w.deps(), isolatedDeps: Partial<typeof d> = isolatedJobs ? { // jobs that may only run on a machine cut off from the others
            policy: { ...d.policy, gateway: { ...d.policy.gateway!, admin: 'sim', isolated_group: 'sg-sim' } },
            spot: (step, host, offer) => step === 'demand' ? { status: 0, stdout: JSON.stringify({ workers: isolatedJobs }), stderr: '' } : d.spot(step, host, offer),
          } : {};
          await w.walk('guardian-spot-workers', { ...d, ...isolatedDeps });
          got.isolated = w.fleet().workers.slice(before).filter(x => x.stage === 'high-risk').map(x => `${x.provider}/${x.market}`);
          got.kinds = w.fleet().workers.slice(before).map(x => x.type.split('-')[0]!);
          got.why = w.events().slice(seen).filter(e => e.kind === 'offer-skip').map(e => String(e.why));
          return { ok: true };
        });
        assert.ok(verdict.ok, name);
        ctx.recorder.event('spot.kinds', { name, ...got });
        return got;
      };
      const count = (kinds: string[], family: string) => kinds.filter(k => k === family).length;

      // C1 the room of 12-23: three machines are bought, none of the full kind, and the disk is named as the reason for stopping
      const today = await buy('today', 1672);
      assert.deepEqual([today.kinds.length, count(today.kinds, 'c2d')], [3, 0]);
      assert.ok(today.why.some(w => w === 'quota: gcp/sim/disk has insufficient room'), today.why.join(' | '));
      // E1 with more disk the buying goes on, and the kind with room for one machine is still bought once at most
      const more = await buy('more', 6860);
      assert.ok(more.kinds.length > 3 && count(more.kinds, 'c2d') === 0 && count(more.kinds, 'n2d') <= 1, more.kinds.join(' '));
      // E2 disk for less than one machine buys none, though the CPUs are free
      assert.deepEqual((await buy('none', 499)).kinds, []);
      // E3 a disk answer that cannot be read is not room, and neither is a quota step that failed
      for (const [name, disk] of [['unread', null], ['failed', undefined]] as const) {
        const unread = await buy(name, disk);
        assert.deepEqual(unread.kinds, []);
        assert.ok(unread.why.includes('quota: cloud headroom unknown'), unread.why.join(' | '));
      }
      // C2 GCP first: with AWS on the list too, the three GCP machines the disk allows are bought before any AWS one
      const both = await buy('both', 1672, [...arm, ...gcp]);
      assert.ok(both.kinds.length > 3 && both.kinds.slice(0, 3).every(k => k.startsWith('n2')), both.kinds.join(' '));
      assert.ok(both.kinds.slice(3).every(k => k.startsWith('r8g')), both.kinds.join(' '));
      // E4 above the line only GCP is bought: five spots live, line at five, so no AWS machine fills in when the GCP disk is full
      assert.equal((await buy('above', 1672, [...arm, ...gcp], 5)).kinds.length, 3); // not-policy: the scene seeds five
      // E7 above the same line, work that needs an isolated machine still gets its AWS spot: only AWS has an isolated place
      const apart = await buy('apart', 1672, [...arm, ...gcp], 5, undefined, 1); // not-policy: the scene seeds five
      assert.deepEqual([apart.isolated, count(apart.kinds, 'r8g.2xlarge')], [['aws/spot'], 1]);
      // E5 the real quota step feeds the real launch: whole limits buy up to the disk, and a missing or impossible limit buys nothing
      const cpus = ['N2_CPUS', 'N2D_CPUS', 'C2D_CPUS'].map(metric => ({ metric, limit: 200, usage: 4 })), machines = { metric: 'INSTANCES', limit: 24, usage: 10 }; // not-policy: fixture
      const disk = { metric: 'SSD_TOTAL_GB', limit: 4812, usage: 3140 }; // not-policy: the answer of 12-23
      assert.equal((await buy('real', null, gcp, undefined, { limits: [...cpus, disk, machines] })).kinds.length, 3);
      for (const [name, limits] of [['no-disk', [...cpus, machines]], ['no-machines', [...cpus, disk]], ['negative', [...cpus, { ...disk, usage: -5000 }, machines]]] as const) {
        const got = await buy(name, null, gcp, undefined, { limits: [...limits] });
        assert.deepEqual([got.kinds, got.why.includes('quota: cloud headroom unknown')], [[], true], name);
      }
      // E6 the same whole limits, but no spot price for GCP: its on-demand price is no stand-in
      assert.deepEqual((await buy('no-price', null, gcp, undefined, { limits: [...cpus, disk, machines], rates: RATES.split('\n').filter(l => !l.startsWith('vm-spot')).join('\n') })).kinds, []);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'src/res-graphs/spot-workers.ts'); }
  },
}];
