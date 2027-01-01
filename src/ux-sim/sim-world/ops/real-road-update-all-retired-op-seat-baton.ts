import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { runSimWorlds } from '../kernel.js';
import { loadSimEvidencePolicy, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { fail, wake, yellow } from '../supervisors/judge-binding.js';
import { declared, side, withCriterion } from '../supervisors/judge-sim-receipt.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'UPDATE-ALL-RETIRED-OP-SEAT-BATON';
const cell = 'RECEIPT-HEAD-CONTROL';
const id = 'REAL-ROAD-UPDATE-ALL-RETIRED-OP-SEAT-BATON';
const prNumber = 55669;
const source = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'PR head receipts come from sim run and bind the next judge wake',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pr');
    const home = join(ctx.universeRoot, 'home');
    mkdirSync(home, { recursive: true });
    const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const command = (exe: string, args: string[], cwd = ctx.universeRoot) => {
      const r = spawnSync(exe, args, { cwd, env, encoding: 'utf8', timeout: 240_000, maxBuffer: 10_000_000 });
      if (r.status !== 0) throw new Error(`${exe} ${args.join(' ')}: ${r.status} ${r.error ?? ''} ${r.stderr} ${r.stdout}`);
      return r.stdout.trim();
    };
    // A fresh synthetic PR contains just the measured scene, not this checkout's history or head.
    const targetPath = 'src/ux-sim/sim-world/ops/update-all-retired-op-seat-baton.ts';
    const fixture = (destination: string) => {
      let from = source; let to = destination;
      mkdirSync(destination, { recursive: true });
      for (const piece of targetPath.split('/')) {
        for (const entry of readdirSync(from)) {
          if (entry !== piece && !(from === source && entry === '.git')) symlinkSync(join(from, entry), join(to, entry));
        }
        from = join(from, piece); to = join(to, piece);
        if (piece.endsWith('.ts')) copyFileSync(from, to);
        else mkdirSync(to);
      }
      command('git', ['init', '-q'], destination);
    };
    fixture(root);
    command('git', ['add', '-f', targetPath], root);
    command('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'synthetic PR head'], root);
    const head = command('git', ['rev-parse', 'HEAD'], root);
    const criterion = withCriterion(yellow(cell, `#${prNumber}`), `${scene} sim world receipts, five seeds and both engines`);
    const pr = { ...declared(prNumber, cell), landedHead: head };
    const receiptPolicy = { ...loadSimEvidencePolicy(), roots: [join(home, '.elanous-test')] };
    const summaries = () => readSimSummaries(receiptPolicy);
    const roots = new Map([[head, root]]);
    const sourceAt = (h: string, path: string) => {
      const at = [...roots].find(([sha]) => sha.startsWith(h))?.[1];
      if (!at) return null;
      const r = spawnSync('git', ['show', `${h}:${path}`], { cwd: at, encoding: 'utf8', env });
      return r.status === 0 ? r.stdout : null;
    };
    const judge = (tag: string, headSha: string) => wake(ctx, tag, ctx.engine, [criterion], [{ ...pr, landedHead: headSha }], [], undefined,
      { ...side([]), simSummaries: summaries, simSourceAt: sourceAt });
    const before = await judge('before', head);
    if (before.signed.length || !before.refused[cell]) return fail('missing-signed', JSON.stringify(before));
    // source: graphs/policies/judging.yaml — the judge requires five distinct seeds.
    const run = async (headSha: string, tree: string) => runSimKit({ ref: `ops/${scene}`, seeds: [1, 2, 3, 4, 5], engine: 'both', pr: prNumber, cell,
      sourceHead: headSha, isolate: 'inline', parent: join(ctx.universeRoot, 'runs'),
      runWorlds: options => runSimWorlds({ ...options, sourceRoot: tree, mainRefRoot: tree }),
      publish: (summaryPath, runId) => {
        const dir = join(home, '.elanous-test', 'sim-world', runId);
        mkdirSync(dir, { recursive: true });
        copyFileSync(summaryPath, join(dir, 'summary.json'));
        return dir;
      },
    });
    const firstRun = await run(head, root);
    const measured = summaries();
    if (firstRun.receipt.verdict !== 'green') return fail('sim-run-red', JSON.stringify(firstRun.receipt));
    if (measured.length !== 5 || measured.some(({ summary }) => summary.sourceHead !== head || summary.scenarios.length !== 2 || summary.scenarios.some(r => r.verdict !== 'pass')))
      return fail('bad-receipts', JSON.stringify(measured));
    const after = await judge('after', head);
    if (JSON.stringify(after.signed) !== JSON.stringify([cell]) || !after.evidence[cell]?.includes('시드 5·graph+legacy·regression 0') || !after.evidence[cell]?.includes(head.slice(0, 12)))
      return fail('not-signed', JSON.stringify(after));
    command('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', 'new PR head'], root);
    const other = command('git', ['rev-parse', 'HEAD'], root);
    roots.set(other, root);
    const mismatch = await judge('other-head', other);
    if (mismatch.signed.length || !mismatch.refused[cell]) return fail('wrong-head-signed', JSON.stringify(mismatch));
    // Change only the outside federation event for seed 5; keep the scene's expectations intact.
    // A separate tree gives the changed scene its own module identity (the runner caches imports).
    const redRoot = join(ctx.universeRoot, 'red-pr');
    fixture(redRoot);
    const target = join(redRoot, targetPath);
    const text = readFileSync(target, 'utf8');
    const event = "retired ? 'org:\\n  seats:\\n    OP: null\\n'";
    if (!text.includes(event)) return fail('event-fixture-moved', event);
    writeFileSync(target, text.replace(event, "retired && ctx.seed !== 5 ? 'org:\\n  seats:\\n    OP: null\\n'"));
    command('git', ['add', '-f', targetPath], redRoot);
    command('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'seed five outside event'], redRoot);
    const redHead = command('git', ['rev-parse', 'HEAD'], redRoot);
    roots.set(redHead, redRoot);
    const redRun = await run(redHead, redRoot);
    const red = summaries().filter(r => r.summary.sourceHead === redHead);
    if (redRun.receipt.verdict !== 'red' || red.length !== 5 || red.some(r => r.summary.scenarios.length !== 2 || r.summary.scenarios.some(row => row.verdict !== (r.summary.seed === 5 ? 'regression' : 'pass'))))
      return fail('seed-five-not-red', `${redRun.receipt.verdict} ${JSON.stringify(red)}`);
    const refused = await judge('red-seed', redHead);
    if (refused.signed.length || !refused.refused[cell]) return fail('red-seed-signed', JSON.stringify(refused));
    ctx.recorder.event('real-road.receipts', { head, other, redHead, runIds: measured.map(r => r.runId), signed: after.signed, redRefusal: refused.refused[cell] });
    return { ok: true };
  },
}];
