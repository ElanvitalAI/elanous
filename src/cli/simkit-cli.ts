// SimKit CLI — `eln sim new` · `eln sim run <pack>` · `eln sim ab` (내부 문서 `SIMKIT`). Modules load inside actions only
// (sim-lazy-registration: registering `sim` must not import the kernel or the graph runner).
import type { Command } from 'commander';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

type Engine = 'legacy' | 'graph' | 'both';
export interface SimKitRunCliOptions { touched?: boolean; base?: string; seeds?: string; world?: string; engine?: string; pr?: string; cell?: string; json?: boolean; parallel?: string }

/** `sim run <arg>`: a SimKit pack ref (world · world/shard · world/SCENE · a pack yaml) rather than a legacy scenario file. */
export function isSimKitRunTarget(arg: string | undefined, opts: SimKitRunCliOptions): boolean {
  if (opts.touched) return true;
  if (arg === undefined) return false;
  if (opts.seeds !== undefined || opts.world !== undefined || opts.pr !== undefined || opts.cell !== undefined || opts.parallel !== undefined) return true;
  // A file path (yaml · absolute · ./) is a pack ref only when it is an existing pack file; a missing one keeps the legacy error.
  if (/\.ya?ml$/iu.test(arg) || arg.startsWith('/') || arg.startsWith('.')) {
    const abs = resolve(arg);
    return existsSync(abs) && statSync(abs).isFile() && /\/src\/ux-sim\/worlds\/(?:packs\/[a-z0-9-]+\/[^/]+|sim-world-[a-z0-9-]+)\.ya?ml$/u.test(abs);
  }
  return !existsSync(arg);
}

function engineOf(text: string | undefined): Engine | undefined {
  if (text === undefined) return undefined;
  if (text !== 'legacy' && text !== 'graph' && text !== 'both') throw new Error(`--engine must be legacy, graph or both: ${text}`);
  return text;
}
function positiveInt(text: string | undefined, flag: string): number | undefined {
  if (text === undefined) return undefined;
  if (!/^[1-9]\d*$/u.test(text)) throw new Error(`${flag} must be a positive integer: ${text}`);
  return Number(text);
}
function envPairs(pairs: readonly string[] | undefined, flag: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf('=');
    if (eq <= 0 || !/^[A-Z_][A-Z0-9_]*$/u.test(pair.slice(0, eq))) throw new Error(`${flag} must be KEY=VALUE: ${pair}`);
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return env;
}
const collect = (value: string, prior: string[] = []) => [...prior, value];

/** `eln sim run --touched [--base <ref>]`: every scene the change touches, one SimKit run per world. 0 touched = exit 0 with a line. */
async function runTouched(opts: SimKitRunCliOptions): Promise<void> {
  const { touchedSimScenes } = await import('../ux-sim/simkit/touched.js');
  const touched = touchedSimScenes(opts.base ?? 'origin/main');
  const worlds = Object.keys(touched.byWorld).sort();
  if (touched.total === 0) { console.log(`sim run --touched: 0 registered scenes touched since ${touched.base} — no sim evidence to run`); return; }
  if (touched.total > touched.cap) {
    console.log(`sim run --touched: ${touched.total} scenes touched > ${touched.cap} (judging diff_scenes_max) — the judge binds none; name the scenes in the goal instead`);
    return;
  }
  let worst = 0;
  for (const world of worlds) {
    process.exitCode = 0;
    await runSimKitCli(world, { ...opts, touched: false }, touched.byWorld[world]);
    worst = Math.max(worst, Number(process.exitCode ?? 0));
  }
  process.exitCode = worst;
}

/** `eln sim run <pack> …` (called by sim-cli's `run` action when isSimKitRunTarget). Exit 0 green or expected-red · 1 red · 2 refused. */
export async function runSimKitCli(ref: string | undefined, opts: SimKitRunCliOptions, onlyScenes?: readonly string[]): Promise<void> {
  if (opts.touched) {
    try { if (ref !== undefined) throw new Error('--touched takes no pack'); await runTouched(opts); }
    catch (error) { console.error(`sim run: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2; }
    return;
  }
  if (ref === undefined) { console.error('sim run: a pack ref or --touched is required'); process.exitCode = 2; return; }
  try {
    const { parseSeeds, runSimKit } = await import('../ux-sim/simkit/run.js');
    const { formatSimKitReceipt } = await import('../ux-sim/simkit/receipt.js');
    const { NEEDS_DATABASE, NO_TYPE_ROOM, onlyToolsMissing, TOOL_MISSING, TOOL_MISSING_EXIT } = await import('../ux-sim/sim-world/scene-tools.js');
    const engine = engineOf(opts.engine);
    const pr = positiveInt(opts.pr, '--pr');
    const parallel = positiveInt(opts.parallel, '--parallel');
    const result = await runSimKit({ ref, ...(onlyScenes ? { onlyScenes } : {}), ...(opts.world ? { world: opts.world } : {}), ...(opts.seeds ? { seeds: parseSeeds(opts.seeds) } : {}),
      ...(engine ? { engine } : {}), ...(pr !== undefined ? { pr } : {}), ...(opts.cell ? { cell: opts.cell } : {}), ...(parallel ? { parallel } : {}),
      ...(opts.json ? {} : { onRow: (row) => console.error(`${row.status.toUpperCase()} ${row.scene} seed ${row.seed} ${Object.entries(row.verdicts).map(([e, v]) => `${e}=${v}`).join(' ')} ${row.wallMs}ms${row.firstDiff ? ` · ${row.firstDiff}` : ''}`) }) });
    if (opts.json) console.log(JSON.stringify({ ...result.receipt, receiptPath: result.receiptPath }));
    else console.log(`${formatSimKitReceipt(result.receipt)}\n  receipt ${result.receiptPath ?? '(none — setup failed)'}`);
    if (result.receipt.verdict === 'not-measured') {
      // the exit that sends the run to another server; 2 stays «refused»
      console.error(`UNMEASURED: ${NO_TYPE_ROOM} · ${ref}`);
      process.exitCode = TOOL_MISSING_EXIT;
    } else if (result.receipt.verdict === 'red') {
      const tools = onlyToolsMissing(result.receipt.runs);
      if (tools === NEEDS_DATABASE) console.error(`UNMEASURED: ${NEEDS_DATABASE} · ${ref}`);
      else if (tools) console.error(`UNMEASURED ${ref} · ${TOOL_MISSING}${tools}`);
      process.exitCode = tools ? TOOL_MISSING_EXIT : 1;
    }
  } catch (error) {
    console.error(`sim run: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

export function registerSimKitCommands(sim: Command): void {
  sim.command('browser-run <scene>')
    .description('Replay a recorded browser run offline against its original or revised recipe')
    .option('--recipe <file>', 'candidate recipe JSON')
    .action(async (scene: string, opts: { recipe?: string }) => {
      try {
        const { replayBrowserScene } = await import('../ux-sim/simkit/browser-run.js');
        const { readFileSync } = await import('node:fs');
        const result = await replayBrowserScene(scene, opts.recipe ? readFileSync(opts.recipe, 'utf8') : undefined);
        console.log(JSON.stringify(result));
        if (!result.ok) process.exitCode = 1;
      } catch {
        console.error('Cannot read browser scene or recipe. Check the input files.');
        process.exitCode = 2;
      }
    });
  sim.command('fixture-from-clone <source>')
    .description('Make a network-zero SimKit site from a local webclone mirror or project capture image')
    .requiredOption('--out <dir>', 'new fixture directory')
    .option('--json', 'structured output')
    .action(async (source: string, opts: { out: string; json?: boolean }) => {
      try {
        const { siteFixtureFromClone } = await import('../ux-sim/site-fixtures/site-fixture.js');
        const result = siteFixtureFromClone(source, opts.out);
        if (opts.json) console.log(JSON.stringify(result));
        else console.log(result.status === 'saved' ? `site fixture saved: ${result.output}` : `site fixture rejected: ${result.reason}`);
        if (result.status !== 'saved') process.exitCode = 2;
      } catch (error) {
        console.error(`sim fixture-from-clone: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
      }
    });
  sim.command('new <target>')
    .description('SimKit: scaffold a scene <world>/<SCENE-ID> — pack row · expect row (red until real) · scene module')
    .option('--title <text>', 'one line: what the scene proves')
    .option('--cell <id>', 'checklist cell the scene is evidence for')
    .option('--json', 'structured output')
    .action(async (target: string, opts: { title?: string; cell?: string; json?: boolean }) => {
      try {
        const { writeSimKitScene } = await import('../ux-sim/simkit/scaffold.js');
        const done = writeSimKitScene(target, { ...(opts.title ? { title: opts.title } : {}), ...(opts.cell ? { cell: opts.cell } : {}) });
        if (opts.json) { console.log(JSON.stringify(done)); return; }
        console.log(`sim new ${done.world}/${done.scene}: ${done.files.length} file(s)`);
        for (const file of done.files) console.log(`  + ${file}`);
        console.log(`next: fill run() · eln sim run ${done.world}/${done.scene} --seeds 1..2 · flip the expect row to green`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });
  sim.command('ab <pack>')
    .description('SimKit: compare two branches/configs on the same scenes and seeds → simkit-ab@1 (b-better · a-better · tie · b-regressed)')
    .requiredOption('--a <ref>', 'side A: git ref or checkout directory (e.g. origin/main)')
    .requiredOption('--b <ref>', 'side B: git ref or checkout directory (e.g. . for this working tree)')
    .option('--a-env <KEY=VALUE>', 'env for side A (repeatable) — a config A/B', collect)
    .option('--b-env <KEY=VALUE>', 'env for side B (repeatable)', collect)
    .option('--seeds <range>', 'seeds N..M | N | N,M (default 1..judging min_seeds)')
    .option('--world <id>', 'registered world to resolve the pack ref in')
    .option('--engine <engine>', 'legacy|graph|both (default both)')
    .option('--json', 'structured output')
    .action(async (pack: string, opts: { a: string; b: string; aEnv?: string[]; bEnv?: string[]; seeds?: string; world?: string; engine?: string; json?: boolean }) => {
      try {
        const { parseSeeds } = await import('../ux-sim/simkit/run.js');
        const { loadSimKitPolicy } = await import('../ux-sim/simkit/policy.js');
        const { formatSimKitAb, runSimKitAb } = await import('../ux-sim/simkit/ab.js');
        const policy = loadSimKitPolicy();
        const seeds = opts.seeds ? parseSeeds(opts.seeds) : Array.from({ length: policy.run.defaultSeeds }, (_, i) => i + 1);
        const { receipt, receiptPath } = await runSimKitAb({ pack, ...(opts.world ? { world: opts.world } : {}), seeds, engine: engineOf(opts.engine) ?? 'both', policy,
          a: { ref: opts.a, env: envPairs(opts.aEnv, '--a-env') }, b: { ref: opts.b, env: envPairs(opts.bEnv, '--b-env') } });
        if (opts.json) console.log(JSON.stringify({ ...receipt, receiptPath }));
        else console.log(`${formatSimKitAb(receipt)}\n  receipt ${receiptPath}`);
        if (receipt.verdict === 'error') process.exitCode = 2;
        else if (receipt.verdict === 'b-regressed') process.exitCode = 1;
      } catch (error) {
        console.error(`sim ab: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 2;
      }
    });
}
