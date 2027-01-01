import { roomTick, type RoomDeps } from '../../../guardian/host-room.js';
import { planHandTrees, type HandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

export interface ScenarioContext { seed: number; universeRoot: string; recorder: { event(name: string, data: unknown): void } }
export interface Scenario { id: string; run(ctx: ScenarioContext): Promise<{ ok: true } | { ok: false; diff: string }> }

const hosts: HostFact[] = ['cloud-a', 'cloud-b', 'healthy'].map(host => ({
  host, state: 'active', health: 'healthy', paid: true, paidApproved: true, preemptible: false,
  roles: ['hand'], tags: ['cloud:vm'], hq: false, priority: 0, ncpu: null, note: null, source: 'ledger',
}));

export const simWorldScenarios: Scenario[] = [{
  id: 'SAFE-CLEANING-THEN-MANY-SERVERS',
  async run(ctx) {
    const safetyPolicy = { maxRemovePerRun: 10, neverRemove: [] } as unknown as HandWtAgePolicy;
    const safety = planHandTrees([
      { path: '/unsaved', recent: false, busy: false, dirty: false, unsaved: true },
      { path: '/mission', recent: false, busy: false, dirty: false, mission: true },
      { path: '/login', recent: false, busy: false, dirty: false, login: true },
      { path: '/finished', recent: false, busy: false, dirty: false },
    ], safetyPolicy);
    if (safety.slice(0, 3).some(v => v.verdict !== 'keep') || safety[3]?.verdict === 'keep') return { ok: false, diff: JSON.stringify(safety) };
    ctx.recorder.event('guardian.safety-rules', safety);
    const calls: Array<{ host: string; kind: 'probe' | 'gc' }> = [];
    let gcStarted = 0;
    let concurrent = false;
    let releaseFirst: (() => void) | undefined;
    const policy = {
      classes: { local: { act_gb: 200, less_gb: 100, stop_gb: 50 }, fixed: { act_gb: 60, less_gb: 40, stop_gb: 30 }, spot: { act_gb: 40, less_gb: 25, stop_gb: 25 } },
      small_disk_share: 0.25, release_ratio: 1.1, tell_to: 'DIRECTOR', clean_try_min: 150, swap: { act_ratio: 0.5, less_free_gb: 16 }, less_stops: [], hold_min: 60, ask_after_min: 30,
      leftover_after_h: 24, probe_ms: 1000, clean: 1 as const, clean_host: '', list_every_min: 60, list_ms: 1000, test_folders_host: '', test_folders_every_min: 120,
      grow_disk_host: '', grow_after_min: 90, grow_gb_month_usd: 0.0912, replace_overlap_h: 24,
    };
    const ssh: RoomDeps['ssh'] = async (host, script) => {
      if (script.includes('echo "FREE $(echo "$smallest"')) {
        calls.push({ host, kind: 'probe' });
        return { status: 0, stdout: host === 'healthy' ? 'FREE 104857600\nAVAIL 104857600\nTOTAL 209715200\nRAM 16777216\nSWAP 0\n' : 'FREE 10485760\nAVAIL 104857600\nTOTAL 104857600\nRAM 16777216\nSWAP 0\n', stderr: '', startMs: 0, endMs: 0 };
      }
      calls.push({ host, kind: 'gc' });
      gcStarted++;
      if (gcStarted === 1) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { releaseFirst = undefined; resolve(); }, 500);
          releaseFirst = () => { clearTimeout(timer); releaseFirst = undefined; resolve(); };
        });
      } else if (gcStarted === 2 && releaseFirst) {
        concurrent = true;
        releaseFirst();
      }
      const freeMbAfter = host === 'cloud-a' ? 80 * 1024 : 10 * 1024;
      return { status: 0, stdout: JSON.stringify({ schema: 'hand-wt-age-receipt/1', at: new Date().toISOString(), apply: true, freeMbBefore: 10 * 1024, freeMbAfter, freedBytes: host === 'cloud-a' ? 70 * 1024 * 1024 * 1024 : 0, removed: host === 'cloud-a' ? ['/hand/finished'] : [], salvaged: [], kept: { 'recent': 1 } }) + '\n', stderr: '', startMs: 0, endMs: 0 };
    };
    const deps: RoomDeps = { hosts, ssh, policy, now: () => new Date('2026-12-29T18:00:00.000Z') };
    const result = await roomTick(ctx.universeRoot, deps);
    const gc = calls.filter(c => c.kind === 'gc');
    const gcHosts = gc.map(c => c.host).sort();
    concurrent = gc.length === 2 && concurrent;
    ctx.recorder.event('guardian.cleanup-pass', { result, gcHosts, concurrent });
    return gcHosts.join(',') === 'cloud-a,cloud-b' && concurrent && !calls.some(c => c.kind === 'gc' && c.host === 'healthy') && result.outcome === 'ok'
      ? { ok: true } : { ok: false, diff: JSON.stringify({ gcHosts, concurrent, result }) };
  },
}];
