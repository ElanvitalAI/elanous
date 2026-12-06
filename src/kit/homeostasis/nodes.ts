// Graph recipe entry of the homeostasis kit (graphs/triggers/recipes.yaml `homeostasis-*`). One JSON line with `outcome` per run —
// the trigger graphs (homeostasis-outer-* · guardian-survival · homeostasis-drill) map it. No LLM anywhere on this path: it runs
// when every brain is down.
//   outer <WATCHER>              one outer pass as a ring watcher
//   kit <agent> <duty> <BY>      one duty playbook as its owner (the plain scheduler path of the emergency kit)
//   drill                        the weekly chaos drill: `eln --test=<homeostasis>/drill-universe sim run --pack homeostasis` (every scene · literal expectations)
import { join } from 'node:path';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';

/** HOMEOSTASIS-DRILL-TEST-ROOT (12-06): the trigger runner's cwd is not a git tree, so a bare `--test` could not pick an isolated
 *  root and refused («cwd 위쪽에 git 트리가 없습니다») — the weekly drill failed with an empty line. The drill names its own
 *  universe under the homeostasis state dir. */
export function drillUniverseDir(homeoDir: string): string {
  return join(homeoDir, 'drill-universe');
}

export function drillArgv(universe: string): string[] {
  return [`--test=${universe}`, 'sim', 'run', '--pack', 'homeostasis'];
}

/** stdout lines, or — when stdout is empty (a refusal before the pack ran) — the stderr lines, so drill.json names the reason. */
export function drillLines(stdout: string, stderr: string): string[] {
  const out = stdout.trim();
  if (out) return out.split('\n');
  const err = stderr.trim();
  return err ? err.split('\n') : [];
}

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
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const live = await import('./live.js'); const { homeoRoot } = await import('./ledger.js');
    const home = homeoRoot(live.liveStateRoot());
    mkdirSync(home, { recursive: true });
    const universe = drillUniverseDir(home);
    mkdirSync(universe, { recursive: true });
    const r = spawnElanousSync(drillArgv(universe), { encoding: 'utf8', timeout: 20 * 60_000 });
    const lines = drillLines(`${r.stdout ?? ''}`, `${r.stderr ?? ''}`);
    writeFileSync(join(home, 'drill.json'), JSON.stringify({ at: new Date().toISOString(), status: r.status, universe, lines }, null, 1));
    return { outcome: r.status === 0 ? 'ok' : 'fail', lines: lines.slice(-24) };
  }
  return { outcome: 'error', error: `unknown homeostasis node ${String(cmd)}` };
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await runNode(process.argv.slice(2)))); }
  catch (e) { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
}
