import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-22T23:28:00.000Z');
const headOf = (pr: number) => pr.toString(16).padStart(40, 'c');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-LANDED-SHARE-SMALL-LANE',
  title: 'On a lane of one or two slots a landed PR takes a turn after two open ones, passes on when one fits no host, and leaves a repair its own slot',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'sealed-small-lane');
    mkdirSync(root, { recursive: true });
    const kinds = parseJobKinds(readFileSync(join(REPO, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const hosts = DEFAULT_HOSTS.filter(h => h.roles.includes('gate')).map(h => h.host);
    const event = (name: string, slots: number, stuck: boolean, repair: boolean, rounds: boolean) => {
      const store = fileDeskStore(join(root, name));
      const ask = (pr: number, landed: boolean, at: number, failed = false) => submit(store, kinds, {
        kind: 'pregate-light', by: landed ? 'JUDGE-BUTLER' : 'STEWARD',
        params: { pr: String(pr), head: headOf(pr), ...(landed ? { merged: 'true' } : {}), ...(failed ? { failed_host: hosts[0]! } : {}) },
      }, at);
      if (stuck) { ask(1, true, T0, true); ask(2, true, T0 + 1000); if (name === 'e12') ask(3, true, T0 + 2000); }
      for (let i = 0; i < 12; i++) { ask(100 + i, false, T0); if (!stuck) ask(200 + i, true, T0 + 1000); }
      if (repair) submit(store, kinds, { kind: 'pr-repair', by: 'STEWARD', params: { pr: '9', head: headOf(9) } }, T0 + 1000);
      const order: string[] = [], counts: number[] = [], repairs: string[] = [], prs: string[] = [];
      let clock = T0 + 60_000;
      for (let i = 0; i < (rounds ? 3 : slots === 6 ? 2 : 1); i++) {
        clock += 10_000;
        const report = dispatchOnce(store, kinds, { nowMs: clock, runnerHost: hosts[1]!, alive: () => true, kill: () => {}, launch: () => 1,
          room: lane => lane === 'test-run' ? [{ host: name === 'e12' ? hosts[0]! : hosts[1]!, free: name === 'e12' ? 2 : 1 }] : [{ host: hosts[0]!, free: slots }], registryHosts: () => new Set(hosts) });
        for (const l of report.launched) {
          const j = store.read(l.key)!;
          if (j.kind === 'pr-repair') repairs.push(j.params.pr!);
          else { order.push(j.params.merged === 'true' ? 'landed' : 'open'); prs.push(j.params.pr!); }
        }
        counts.push(store.list().filter(j => j.status === 'running' && j.kind === 'pregate-light').length);
        if (rounds) for (const j of store.list()) if (j.status === 'running' && j.kind === 'pregate-light') store.remove(j.key);
      }
      return { order, counts, repairs, prs };
    };
    const cases: { part: string; event: () => unknown; expect: unknown }[] = [
      { part: 'C1.1 first three dispatch labels with one slot', event: () => event('c11', 1, false, false, true).order.slice(0, 3), expect: ['open', 'open', 'landed'] },
      { part: 'C1.2 first three dispatch labels with two slots', event: () => event('c12', 2, false, false, true).order.slice(0, 3), expect: ['open', 'open', 'landed'] },
      { part: 'E1.1 first dispatched PR number with an unavailable host', event: () => event('e11', 3, true, false, false).prs[0], expect: '2' },
      { part: 'E1.2 dispatched repair PR numbers with an unavailable host', event: () => event('e12', 6, true, true, false).repairs, expect: ['9'] },
      ...[1, 2, 3, 6].map((slots, i) => ({ part: `U1.${i + 1} dispatch count, repair PR numbers${slots <= 2 ? " and first three dispatch labels" : ""} with ${slots} slots`, event: () => {
        const filled = event(`u${slots}`, slots, false, true, false);
        const turns = slots <= 2 ? event(`ut${slots}`, slots, false, true, true).order.slice(0, 3) : undefined;
        return { filled: filled.counts.at(-1), repairs: filled.repairs, ...(turns ? { turns } : {}) };
      }, expect: { filled: slots, repairs: ['9'], ...(slots <= 2 ? { turns: ['open', 'open', 'landed'] } : {}) } })),
    ];
    const failures: string[] = [];
    for (const c of cases) {
      try {
        const observed = c.event();
        if (JSON.stringify(observed) !== JSON.stringify(c.expect)) failures.push(`${c.part}: expected ${JSON.stringify(c.expect)}, observed ${JSON.stringify(observed)}`);
      } catch (error) { failures.push(`${c.part}: expected ${JSON.stringify(c.expect)}, observed error ${String(error)}`); }
    }
    const result = await runSimWorlds({ worldId: 'judge', only: 'JUDGE-RECEIPT-LANE-SHARE', seed: ctx.seed, engine: ctx.engine,
      stateRoot: ctx.universeRoot, runId: 'judge-landed-share-small-lane', expectBaseFile: null, isolate: 'inline' });
    const row = result.scenarios[0];
    ctx.recorder.event('judge-landed-share-small-lane', { ok: result.ok, verdict: row?.verdict ?? null, diff: row?.diffFirstLine ?? null, failures });
    if (!result.ok || result.scenarios.length !== 1 || row?.verdict !== 'pass') failures.push(`Existing receipt lane scene failed: expected pass, observed ${row?.diffFirstLine ?? 'missing result'}`);
    // The kernel retains its first ASCII line; U+2028 preserves every part as a separate diagnostic line.
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];