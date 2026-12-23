// AUDIT-ACTS-ONE-PROCESS: every act of one audit in one child process, through the same command definitions as `eln`.
// 12-23: an audit makes ~20 calls and each one started a whole `eln` (30–45 s on a loaded HQ, a second of it the work). The 14:23 run was cut at
// its 15 minutes and wrote no audit row, and the numbers of the other organs waited behind it.
// One result line per act as it ends: when the time is up the acts that ended keep their results, and the rest say so and come back next hour.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeSync } from 'node:fs';
import { Command } from 'commander';
import { elanousInvocation } from '../../instance/spawn-elanous.js';

export interface ActResult { readonly rc: number | null; readonly out: string; readonly ms?: number }
/** One result per argv, in order · undefined = the time was up before this act. */
export type ActsRunner = (argvs: readonly (readonly string[])[], timeoutMs: number) => (ActResult | undefined)[];
export const NOT_REACHED = 'not-reached: the time of this audit was up';

const tail = (s: string): string => s.trim().split('\n').slice(-2).join(' · ').slice(0, 240);

export function oneProcessRunner(budgetMs: number, script = import.meta.path): ActsRunner {
  return (argvs, timeoutMs) => {
    if (!argvs.length) return [];
    const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ argvs, timeoutMs }), encoding: 'utf8', timeout: budgetMs, env: elanousInvocation([]).env });
    const got: (ActResult | undefined)[] = argvs.map(() => undefined);
    for (const l of (r.stdout ?? '').split('\n')) {
      try { const { i, ...x } = JSON.parse(l) as ActResult & { i: number }; if (i in got) got[i] = x; } catch { /* a cut last line */ }
    }
    // A child that never answered is a broken runner, not a busy hour: every act carries its words.
    if (r.status !== 0 && !r.signal && !got.some(Boolean)) return argvs.map(() => ({ rc: r.status ?? 1, out: tail(r.stderr ?? '') || 'the act process ended without a result' }));
    return got;
  };
}

/** The commands the acts of graphs/policies/op-landing-audit.yaml name. Another root is refused, never guessed. */
const ROOTS: Readonly<Record<string, (p: Command) => Promise<void>>> = {
  msg: async p => (await import('../../cli/msg-cli.js')).registerMsgCommands(p),
  job: async p => (await import('../gate-desk/cli.js')).registerJobCommands(p),
  land: async p => (await import('../../cli/land-graph-cli.js')).registerLandCommands(p),
  autopilot: async p => (await import('../../cli/autopilot-goal-cli.js')).registerAutopilotGoalCommands(p),
};
class Exit extends Error { constructor(readonly code: number) { super(`exit ${code}`); } }

export async function runActs(argvs: readonly (readonly string[])[], timeoutMs: number, done: (i: number, r: ActResult) => void, roots = ROOTS): Promise<void> {
  const out = { write: process.stdout.write, err: process.stderr.write, exit: process.exit, log: console.log, error: console.error, code: process.exitCode };
  let said = '';
  const hear = ((s: string | Uint8Array) => { said += typeof s === 'string' ? s : Buffer.from(s).toString('utf8'); return true; }) as typeof process.stdout.write;
  process.stdout.write = hear; process.stderr.write = hear;
  console.log = console.error = (...a: unknown[]) => { said += `${a.map(String).join(' ')}\n`; };
  process.exit = ((code?: number) => { throw new Exit(code ?? Number(process.exitCode ?? 0)); }) as typeof process.exit;
  const program = new Command().exitOverride(); const known = new Set<string>();
  try {
    for (const [i, argv] of argvs.entries()) {
      const at = Date.now(); said = ''; process.exitCode = 0;
      let rc: number | null; let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const root = argv[0] ?? ''; const add = Object.hasOwn(roots, root) ? roots[root] : undefined;
        if (!add) throw new Error(`no act command «${root}»`);
        if (!known.has(root)) { await add(program); known.add(root); }
        const late = new Promise<null>(r => { timer = setTimeout(() => r(null), timeoutMs); }); // the time limit of one act
        const end = await Promise.race([program.parseAsync([...argv], { from: 'user' }).then(() => true), late]);
        rc = end === null ? null : Number(process.exitCode ?? 0);
      } catch (e) {
        rc = e instanceof Exit ? e.code : (e as { exitCode?: number }).exitCode ?? 1;
        if (!(e instanceof Exit)) said += `\n${e instanceof Error ? e.message : String(e)}`;
      } finally { clearTimeout(timer); }
      done(i, { rc, out: tail(said) || (rc === null ? 'timeout' : ''), ms: Date.now() - at });
    }
  } finally {
    process.stdout.write = out.write; process.stderr.write = out.err; process.exit = out.exit; console.log = out.log; console.error = out.error; process.exitCode = out.code ?? 0;
  }
}

if (import.meta.main) {
  const { argvs, timeoutMs } = JSON.parse(readFileSync(0, 'utf8')) as { argvs: string[][]; timeoutMs: number };
  await runActs(argvs, timeoutMs, (i, r) => { writeSync(1, `${JSON.stringify({ i, ...r })}\n`); });
  process.exit(0); // a late act may still hold the process open
}
