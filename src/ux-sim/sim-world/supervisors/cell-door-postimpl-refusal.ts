import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadCellDoorPolicy } from '../../../kit/cell-door/index.js';
import { runReviewUnit } from '../../../kit/dev-review/live.js';
import { defaultDevReviewPolicy, type DevReviewLedgerRow } from '../../../kit/dev-review/index.js';
import type { SimWorldScenario } from '../types.js';

const WORLD = 'supervisors';

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.email=cell-door@sim.invalid', '-c', 'user.name=cell-door', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function addScene(repo: string, registry: string, id: string, expect: 'green' | 'red'): void {
  const slug = id.toLowerCase();
  const module = `src/ux-sim/sim-world/${WORLD}/${slug}.ts`;
  const files: Record<string, string> = {
    [join(registry, 'packs', WORLD, `${slug}.yaml`)]: `schema: 1\nworld: ${WORLD}\nscenarios:\n  - { id: ${id}, module: ${module} }\n`,
    [join(registry, 'expect', WORLD, `${slug}.json`)]: JSON.stringify({ schema: 1, entries: { [`${WORLD}/${id}`]: {
      expect, reason: `${id} as its PR writes it`, ...(expect === 'green' ? { greenSince: 'its PR' } : { redReason: `${id} not built yet` }),
    } } }),
    [module]: 'export const simWorldScenarios = [];\n',
  };
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
}

function commit(repo: string, message: string): string {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

const contractOf = (refs: string[]) => ({
  contract: 'goal-contract@1',
  core: refs.map((ref, i) => ({ id: `C${i + 1}`, claim: `claim ${i + 1}`, security4: 'none', proof: { kind: 'sim', ref, status: 'new' } })),
  edges: [],
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-DOOR-POSTIMPL-REFUSAL',
  title: 'post-impl checks contract scenes on the PR head: own green scene passes · another PR\'s scene and red scenes are refused by name',
  async run(ctx) {
    const registry = loadCellDoorPolicy().sceneRegistry;
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    addScene(repo, registry, 'BASE-RED', 'red');
    const main = commit(repo, 'main');
    git(repo, 'checkout', '-q', '-b', 'pr-other');
    addScene(repo, registry, 'OTHER-PR-SCENE', 'green');
    const prOther = commit(repo, 'another open PR');
    git(repo, 'checkout', '-q', main);
    git(repo, 'checkout', '-q', '-b', 'pr-own');
    addScene(repo, registry, 'OWN-SCENE', 'green');
    const prOwn = commit(repo, 'the PR under review');

    let reviews = 0;
    const review = async (head: string, refs: string[]) => {
      reviews += 1;
      const rows: DevReviewLedgerRow[] = [];
      const result = await runReviewUnit('post-impl', { cell: 'BOUND-CELL', pr: 1, head, facts: {}, contract: contractOf(refs) }, {
        root: join(ctx.universeRoot, `state-${reviews}`), repo, policy: defaultDevReviewPolicy,
        ports: { write: true, now: () => new Date(0), writeCriterion: () => false, commentPr: () => true, appendEvidence: () => true, record: row => rows.push(row) },
      });
      return { exit: result.exit, why: String(rows.find(r => r.unit === 'post-impl')?.why ?? '') };
    };

    const own = await review(prOwn, [`${WORLD}/OWN-SCENE`]);
    const mixed = await review(prOwn, [`${WORLD}/OWN-SCENE`, `${WORLD}/OTHER-PR-SCENE`, `${WORLD}/BASE-RED`, `${WORLD}/MISSING-SCENE`]);
    const other = await review(prOther, [`${WORLD}/OTHER-PR-SCENE`]);
    ctx.recorder.event('cell-door.postimpl', { own, mixed, other });

    const failures: string[] = [];
    if (own.exit === 'rejected' || own.why.includes('REFUSE cell')) failures.push('own green scene refused');
    if (mixed.exit !== 'rejected') failures.push('mixed contract not refused');
    if (!mixed.why.includes(`scene not registered on this head: ${WORLD}/OTHER-PR-SCENE, ${WORLD}/MISSING-SCENE`)) failures.push('another PR\'s scene or the missing scene not named');
    if (!mixed.why.includes(`scene still red: ${WORLD}/BASE-RED`)) failures.push('red scene not named');
    if (mixed.why.includes(`${WORLD}/OWN-SCENE`)) failures.push('own green scene named in refusal');
    if (other.exit === 'rejected') failures.push('scene on its own PR head refused');
    return failures.length === 0 ? { ok: true } : { ok: false, reason: failures.join(' · '), diff: JSON.stringify({ own, mixed, other }) };
  },
}];
