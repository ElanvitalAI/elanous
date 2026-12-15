import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pickLandPregateReceipt } from '../../../cli/land-graph-cli.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/refusal-incident.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'RED-SAME-DIFF-NO-REPREGATE',
  title: 'Return unchanged content RED to its author once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-14T00:00:00Z', GIT_COMMITTER_DATE: '2026-12-14T00:00:00Z' },
    }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Sim Author');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    const commit = (file: string, value: string) => {
      writeFileSync(join(repo, file), value);
      git('add', file);
      git('commit', '-qm', value);
      return git('rev-parse', 'HEAD');
    };
    commit('base.ts', 'base');
    git('checkout', '-qb', 'feature');
    const old = commit('feature.ts', `original seed ${ctx.seed}`);
    const heads = Array.from({ length: 3 }, (_, i) => {
      git('checkout', '-q', 'main');
      const main = commit(`main-${i}.ts`, `main change ${i}`);
      git('update-ref', 'refs/remotes/origin/main', main);
      git('checkout', '-q', 'feature');
      git('merge', '-q', '--no-edit', 'main');
      return git('rev-parse', 'HEAD');
    });
    const changed = commit('feature.ts', ctx.seed % 2 === 0 ? `original  seed ${ctx.seed}` : 'author fix');
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr = (number: number, head: string): PrInfo => ({
      number, head, base: 'main', draft: false, state: 'OPEN', title: `PR ${number}`,
      author: 'HAND-21', headRef: `hand21/feature-${number}`, files: ['src/feature.ts'],
    });
    const dirs = new Map<number, string[]>();
    function red(number: number, head: string, name: string, exit: number) {
      const dir = join(root, 'PREGATE-RED', `${number}-${head.slice(0, 12)}-host-a`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
        pr: number, head, host: 'host-a', status: 'RED', focused: ['src/feature.test.ts'],
        steps: name === 'focused' ? [{ name, exit }] : [{ name: 'focused', exit: 0 }, { name, exit }],
      }));
      dirs.set(number, [dir]);
    }
    const contentStage = ['changed-tsc', 'focused', 'rules-and-ratchets'][(ctx.seed - 1) % 3]!;
    const infraStage = ['changed-tsc', 'checkout', 'install'][(ctx.seed - 1) % 3]!;
    red(101, old, contentStage, 1);
    red(102, heads[0]!, infraStage, infraStage === 'changed-tsc' ? 124 : 1);
    const infra = pr(102, heads[0]!);
    let current = pr(101, heads[0]!);
    const submissions: Array<[number, string | undefined]> = [];
    const returns: string[] = [];
    const cells: string[] = [];
    const ids = new Set<string>();
    const incident = ctx.seed >= 4
      ? loadIncidentPolicy(resolve(import.meta.dir, '../../../../graphs/loop-agents/land-steward/policies.yaml'))
      : null;
    if (ctx.seed >= 4 && !incident) throw new Error('Land incident policy did not load');
    const opened: string[] = [];
    const deps: LandDeps = {
      ...(incident ? { incident } : {}),
      stateRoot: root, org: { path: org }, mode: 'live', slots: 2, terminalOwner: 'TC',
      now: () => new Date('2026-12-14T01:00:00Z'),
      listPrs: async () => [current, infra],
      prNow: async n => n === current.number ? current : n === infra.number ? infra : null,
      receipt(n, head) {
        return pickLandPregateReceipt(n, head, repo, root, [], dirs.get(n) ?? []);
      },
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => { throw new Error('Unexpected land attempt'); },
      post: (seat, body) => { if (/#101[ @]/u.test(body)) returns.push(seat); },
      record: () => {},
      repairCell: {
        policy: () => loadRepairCellPolicy(),
        board: () => ({ version: '0.4.16', ids }),
        add(_version, input) { cells.push(input.id); ids.add(input.id); },
      },
      finisher: {
        launchPregate(p, opts) { submissions.push([p.number, opts?.avoidHost]); return { ok: true, pid: 101 }; },
        alive: () => true,
        refresh: () => { throw new Error('Unexpected refresh'); },
      },
    };
    const decisions = [];
    for (const head of heads) {
      current = pr(101, head);
      const result = await tickLand(deps);
      const decision = result.decisions.find(row => row.pr === 101);
      decisions.push([decision?.cls, decision?.next?.owner]);
      opened.push(...(result.incidents?.opened ?? []));
    }
    const beforeFix = submissions.length;
    current = pr(101, changed);
    await tickLand(deps);
    const actual = { decisions, beforeFix, submissions, returns, cells, opened };
    ctx.recorder.event('pregate.same-diff', actual);
    const expected = {
      decisions: [['pregate-red', 'HAND-21'], ['pregate-red', 'HAND-21'], ['pregate-red', 'HAND-21']],
      beforeFix: 1,
      submissions: [[102, 'host-a'], [101, undefined]],
      returns: ['HAND-21'],
      cells: ['LAND-REPAIR-101'],
      opened: ctx.seed >= 4 ? ['pr-101-pregate-red'] : [],
    };
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}` };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'OPS-RED-SAME-DIFF-NO-REPREGATE' },
];
