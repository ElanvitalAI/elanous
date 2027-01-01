// TOGETHER-MAIN-MOVED — When main moves after a check, carryReceipt decides reuse and reruns when unknown
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carryAcrossMain, carryReceipt } from '../../../kit/receipt-carry/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const assert: (ok: unknown, why: string) => asserts ok = (ok, why) => { if (!ok) throw Error(why); };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TOGETHER-MAIN-MOVED',
    title: 'When main moves after a check, carryReceipt decides reuse and reruns when unknown',
    async run(ctx) {
      try {
        const root = join(ctx.universeRoot, `${ctx.engine}-main-moved`);
        const repo = join(root, 'repo');
        const stateRoot = join(root, 'state');
        mkdirSync(repo, { recursive: true });
        mkdirSync(stateRoot, { recursive: true });

        const git = (...args: string[]) => {
          const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo });
          if (r.exitCode) throw Error(r.stderr.toString());
          return r.stdout.toString().trim();
        };

        git('init', '-qb', 'main');
        mkdirSync(join(repo, 'src'), { recursive: true });
        writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
        writeFileSync(join(repo, 'src/b.ts'), 'export const b = 1;\n');
        git('add', '.');
        git('commit', '-qm', 'base');
        const m0 = git('rev-parse', 'HEAD');

        // PR #101 modifies src/a.ts
        git('checkout', '-qB', 'pr-101', m0);
        writeFileSync(join(repo, 'src/a.ts'), 'export const a = 2;\n');
        git('add', 'src/a.ts');
        git('commit', '-qm', 'pr 101');
        const head101 = git('rev-parse', 'HEAD');

        // Main moves to m1 modifying disjoint src/b.ts
        git('checkout', '-q', 'main');
        writeFileSync(join(repo, 'src/b.ts'), 'export const b = 2;\n');
        git('add', 'src/b.ts');
        git('commit', '-qm', 'main disjoint');
        const m1 = git('rev-parse', 'HEAD');

        const disjointDecision = carryReceipt({
          repo, stateRoot, pr: 101, oldHead: head101, newHead: head101,
          kind: 'cheap-check', mainRange: { from: m0, to: m1 }, inspectOnly: true,
        });
        assert(disjointDecision.verdict === 'carry', `expected disjoint cheap-check to carry, got ${JSON.stringify(disjointDecision)}`);

        // Main moves to m2 modifying overlapping src/a.ts
        writeFileSync(join(repo, 'src/a.ts'), 'export const a = 3;\n');
        git('add', 'src/a.ts');
        git('commit', '-qm', 'main overlap');
        const m2 = git('rev-parse', 'HEAD');

        const overlapDecision = carryReceipt({
          repo, stateRoot, pr: 101, oldHead: head101, newHead: head101,
          kind: 'cheap-check', mainRange: { from: m0, to: m2 }, inspectOnly: true,
        });
        assert(overlapDecision.verdict === 'rerun', `expected overlapping main move to rerun, got ${JSON.stringify(overlapDecision)}`);

        // Unknown / unmeasurable main impact via carryAcrossMain: overlapping + none -> rerun; failed -> aside
        const acrossOverlap = carryAcrossMain({ stands: false, measured: 'overlapping' }, () => 'none');
        assert(acrossOverlap.verdict === 'rerun', `expected overlapping carryAcrossMain to rerun, got ${JSON.stringify(acrossOverlap)}`);
        const acrossFailed = carryAcrossMain({ stands: false, measured: 'overlapping' }, () => 'failed');
        assert(acrossFailed.verdict === 'aside', `expected failed regate carryAcrossMain to aside, got ${JSON.stringify(acrossFailed)}`);

        // Unknown mainRange (unmeasurable sha) in carryReceipt must never reuse (must return rerun)
        const unknownRange = carryReceipt({
          repo, stateRoot, pr: 101, oldHead: head101, newHead: head101,
          kind: 'cheap-check', mainRange: { from: '0'.repeat(40), to: m2 }, inspectOnly: true,
        });
        assert(unknownRange.verdict === 'rerun', `expected unmeasurable mainRange to rerun, got ${JSON.stringify(unknownRange)}`);

        ctx.recorder.event('together-main-moved', {
          disjoint: disjointDecision.verdict,
          overlap: overlapDecision.verdict,
          acrossOverlap: acrossOverlap.verdict,
          unknownRange: unknownRange.verdict,
        });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(String(e));
      }
    },
  },
];
