// HEAL-SERVERS-SIDE-BY-SIDE: the three server steps of one HEAL run, at the same time. One after another they took 5 to 7 minutes of
// waiting for answers (12-23), and a server that failed waited that long for its turn. Each keeps its own command and limit in
// recipes.yaml; a name ending in «?» is told in the result but never fails the run.
//   bun src/guardian/heal-servers.ts host-room guardian-host-sanity 'host-room-list?'
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { terminateTree } from '../shell-primitive/terminate-tree.js';

export interface Step { outcome: string; ms: number; why?: string; skipped?: boolean; answer?: unknown }

/** One command, ended at its own limit with everything it started, SIGKILL at last. It stays in the run's process group, so stopping the run
 *  still reaches it. Nothing it left behind can hold the answer: the pipe is closed too. */
export function runStep(command: string, limit: number, env: NodeJS.ProcessEnv): Promise<Step> {
  const start = Date.now();
  return new Promise(done => {
    let out = '', late = false;
    const child = spawn('sh', ['-c', `exec ${command}`], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    // This step's own limit from recipes.yaml: a server that does not answer is cut here, tree and all, and the other steps keep their result.
    const timer = setTimeout(() => { late = true; void terminateTree(child, { group: false, descendants: true }).then(r => {
      child.stdout.destroy(); finish({ outcome: 'fail', why: `cut at ${limit} ms${r.terminated ? '' : ' · it may still run'}` }); }); }, limit);
    const finish = (r: Omit<Step, 'ms'>) => { clearTimeout(timer); done({ ...r, ms: Date.now() - start }); };
    child.stdout.on('data', d => { out += String(d); });
    child.on('error', e => finish({ outcome: 'error', why: e.message }));
    child.on('close', code => {
      if (late) return;
      try {
        const answer = JSON.parse(out.trim().split('\n').pop() ?? '') as { outcome?: string; why?: string; skipped?: boolean };
        finish({ outcome: code === 0 && answer.outcome ? answer.outcome : 'fail', ...(answer.why ? { why: answer.why } : {}), ...(answer.skipped === true ? { skipped: true } : {}), answer });
      } catch { finish({ outcome: 'fail', why: `no answer, exit ${code}` }); }
    });
  });
}

export async function healServers(names: readonly string[], dir: string, env: NodeJS.ProcessEnv = process.env) {
  const recipes = parse(readFileSync(join(dir, 'recipes.yaml'), 'utf8')) as Record<string, { command: string; timeout_ms: number }>;
  const steps = names.map(n => ({ name: n.replace(/\?$/u, ''), counts: !n.endsWith('?') }));
  for (const s of steps) if (!recipes[s.name]?.command || !(recipes[s.name]!.timeout_ms > 0)) throw Error(`recipes.yaml: ${s.name} needs a command and a timeout_ms`);
  const hasTick = steps.some(s => s.name === 'host-room');
  const results = await Promise.all(steps.map(s => runStep(recipes[s.name]!.command, recipes[s.name]!.timeout_ms,
    hasTick && s.name === 'host-room-list' ? { ...env, ELANOUS_ROOM_WAIT_FOR_TICK: '1' } : env)));
  // A skipped host-sanity tick is owned by the process holding its lock; preserve its failed step, but do not fail this graph run.
  const failed = steps.flatMap((s, i) => s.counts && !results[i]!.skipped && results[i]!.outcome !== 'ok' ? [`${s.name}: ${results[i]!.why ?? results[i]!.outcome}`] : []);
  return { outcome: failed.length ? 'fail' : 'ok', ...(failed.length ? { why: failed.join(' · ') } : {}), steps: Object.fromEntries(steps.map((s, i) => [s.name, results[i]!])) };
}

if (import.meta.main) console.log(JSON.stringify(await healServers(process.argv.slice(2), process.env.ELANOUS_GRAPH_DIR ?? join(import.meta.dir, '../../graphs/triggers'))));
