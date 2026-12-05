// Graph recipe entry of the homeostasis kit (graphs/triggers/recipes.yaml `homeostasis-*`). One JSON line with `outcome` per run —
// the trigger graphs (homeostasis-outer-* · guardian-survival · homeostasis-drill) map it. No LLM anywhere on this path: it runs
// when every brain is down.
//   outer <WATCHER>              one outer pass as a ring watcher
//   kit <agent> <duty> <BY>      one duty playbook as its owner (the plain scheduler path of the emergency kit)
//   drill                        the weekly chaos drill: `eln --test sim run --pack homeostasis` (every scene · literal expectations)
import { join } from 'node:path';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';

export async function runNode(argv: readonly string[]): Promise<Record<string, unknown>> {
  const [cmd, a, b, c] = argv;
  if (cmd === 'outer') {
    const { runOuter } = await import('./cli.js');
    const r = await runOuter(String(a ?? ''));
    return { outcome: 'ok', rows: r.rows.length, late: r.rows.filter(x => x.state === 'late').length, deputy: r.rows.filter(x => x.rung === 'deputy').length, inner: r.inner, peers: r.peers, cards: r.cards };
  }
  if (cmd === 'kit') {
    const live = await import('./live.js');
    const r = live.runDutyPlaybook(String(a), String(b), String(c ?? '').toUpperCase(), false);
    await live.flushCards();
    return { outcome: r.result ? 'ok' : 'yielded', lease: r.lease, trail: r.result?.trail ?? [], usedDefault: r.result?.usedDefault ?? null };
  }
  if (cmd === 'drill') {
    const r = spawnElanousSync(['--test', 'sim', 'run', '--pack', 'homeostasis'], { encoding: 'utf8', timeout: 20 * 60_000 });
    const lines = `${r.stdout ?? ''}`.trim().split('\n');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const live = await import('./live.js'); const { homeoRoot } = await import('./ledger.js');
    const out = join(homeoRoot(live.liveStateRoot()), 'drill.json');
    mkdirSync(join(homeoRoot(live.liveStateRoot())), { recursive: true });
    writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), status: r.status, lines }, null, 1));
    return { outcome: r.status === 0 ? 'ok' : 'fail', lines: lines.slice(-24) };
  }
  return { outcome: 'error', error: `unknown homeostasis node ${String(cmd)}` };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await runNode(process.argv.slice(2)))); }
  catch (e) { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
}
