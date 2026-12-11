// CELL-DOOR-POSTIMPL-REFUSAL — post-impl@1 on a PR bound to a contract cell runs the cell door (`eln work cell check` semantics) on
// the PR head's own tree and records the refusal row naming each unregistered or red contract scene before the land decision.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadCellDoorPolicy } from '../cell-door/index.js';
import { defaultDevReviewPolicy, type DevReviewLedgerRow, type DevReviewPorts } from './index.js';
import { runReviewUnit } from './live.js';

const policy = loadCellDoorPolicy();
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const temp = (prefix: string): string => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.email=cell-door@test.invalid', '-c', 'user.name=cell-door', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function write(repo: string, rel: string, body: string): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), body);
}
/** One scene as a PR writes it: pack shard ⊕ expect shard ⊕ module, under the policy's scene registry. */
function addScene(repo: string, world: string, id: string, expectRow: 'green' | 'red'): void {
  const slug = id.toLowerCase();
  const module = `src/ux-sim/sim-world/${world}/${slug}.ts`;
  write(repo, join(policy.sceneRegistry, 'packs', world, `${slug}.yaml`), `schema: 1\nworld: ${world}\nscenarios:\n  - { id: ${id}, module: ${module} }\n`);
  write(repo, join(policy.sceneRegistry, 'expect', world, `${slug}.json`), JSON.stringify({ schema: 1, entries: { [`${world}/${id}`]: { expect: expectRow, reason: `${id} as the PR writes it`, ...(expectRow === 'green' ? { greenSince: 'this PR' } : { redReason: `${id} not built yet` }) } } }));
  write(repo, module, 'export const simWorldScenarios = [];\n');
}

/** main has a red scene · PR A (under review) adds its own green scene · PR B (another open PR) adds a scene PR A never carries. */
function prRepo(): { repo: string; main: string; prA: string; prB: string } {
  const repo = temp('cell-door-live-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  addScene(repo, 'supervisors', 'BASE-RED', 'red');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'main');
  const main = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'pr-b');
  addScene(repo, 'supervisors', 'OTHER-PR-SCENE', 'green');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'pr b');
  const prB = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', main);
  git(repo, 'checkout', '-q', '-b', 'pr-a');
  addScene(repo, 'supervisors', 'OWN-SCENE', 'green');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'pr a');
  const prA = git(repo, 'rev-parse', 'HEAD');
  return { repo, main, prA, prB };
}

const contractOf = (refs: { core: string[]; edges?: string[] }) => ({
  contract: 'goal-contract@1',
  core: refs.core.map((ref, i) => ({ id: `C${i + 1}`, claim: `claim ${i + 1}`, security4: 'none', proof: { kind: 'sim', ref, status: 'new' } })),
  edges: (refs.edges ?? []).map((ref, i) => ({ id: `E${i + 1}`, case: `edge ${i + 1}`, expect: 'pinned', proof: { kind: 'sim', ref, status: 'new' } })),
});

function ports(): { ports: DevReviewPorts; rows: DevReviewLedgerRow[]; comments: string[] } {
  const rows: DevReviewLedgerRow[] = [];
  const comments: string[] = [];
  return { rows, comments, ports: {
    write: true, now: () => new Date(0), writeCriterion: () => false,
    commentPr: (_pr, body) => { comments.push(body); return true; }, appendEvidence: () => true, record: row => { rows.push(row); },
  } };
}

describe('post-impl@1 cell check on the PR head (CELL-DOOR-POSTIMPL-REFUSAL)', () => {
  const fx = prRepo();
  const run = (head: string, contract: unknown, p = ports()) =>
    runReviewUnit('post-impl', { cell: 'BOUND-CELL', pr: 7, head, facts: {}, contract }, { root: temp('cell-door-live-state-'), repo: fx.repo, policy: defaultDevReviewPolicy, ports: p.ports })
      .then(result => ({ result, ...p }));

  test('C1: the refusal row names each unregistered and each red contract scene on the PR head', async () => {
    const { result, rows, comments } = await run(fx.prA, contractOf({ core: ['supervisors/MISSING-SCENE', 'supervisors/BASE-RED'], edges: ['supervisors/OWN-SCENE'] }));
    expect(result.exit).toBe('rejected');
    const row = rows.find(r => r.unit === 'post-impl');
    expect(row?.outcome).toBe('rejected');
    expect(row?.incomplete).not.toBe(true);
    expect(row?.why).toContain('REFUSE cell BOUND-CELL');
    expect(row?.why).toContain('scene not registered on this head: supervisors/MISSING-SCENE');
    expect(row?.why).toContain('scene still red: supervisors/BASE-RED');
    expect(row?.why).not.toContain('supervisors/OWN-SCENE');
    expect(comments.length).toBe(1);
    expect(comments[0]).toContain(`PR 7@${fx.prA.slice(0, 12)}`);
    expect(comments[0]).toContain('supervisors/MISSING-SCENE');
    expect(comments[0]).toContain('supervisors/BASE-RED');
  }, 60_000);

  test('E1: a scene the PR\'s own diff adds with a green expect shard passes the cell check', async () => {
    const { result, rows } = await run(fx.prA, contractOf({ core: ['supervisors/OWN-SCENE'], edges: ['supervisors/OWN-SCENE'] }));
    expect(result.exit).not.toBe('rejected');
    expect(rows.find(r => r.unit === 'post-impl')?.why ?? '').not.toContain('REFUSE cell');
  }, 60_000);

  test('E1: a scene only on another open PR does not count for this PR head', async () => {
    const contract = contractOf({ core: ['supervisors/OTHER-PR-SCENE'], edges: ['supervisors/OWN-SCENE'] });
    const onA = await run(fx.prA, contract);
    expect(onA.result.exit).toBe('rejected');
    expect(onA.rows.find(r => r.unit === 'post-impl')?.why).toContain('scene not registered on this head: supervisors/OTHER-PR-SCENE');
    const onB = await run(fx.prB, contractOf({ core: ['supervisors/OTHER-PR-SCENE'], edges: ['supervisors/OTHER-PR-SCENE'] }));
    expect(onB.result.exit).not.toBe('rejected');
  }, 60_000);

  test('an unreadable PR head refuses fail-closed and marks the row incomplete (retried on the next tick)', async () => {
    const { result, rows } = await run('0'.repeat(40), contractOf({ core: ['supervisors/OWN-SCENE'], edges: ['supervisors/OWN-SCENE'] }));
    expect(result.exit).toBe('rejected');
    const row = rows.find(r => r.unit === 'post-impl');
    expect(row?.why).toContain('cell check unavailable: PR head scene registry unavailable');
    expect(row?.incomplete).toBe(true);
  }, 60_000);

  test('a PR bound to a cell without a contract keeps the review outcome (no cell check)', async () => {
    const { result, rows } = await run(fx.prA, undefined);
    expect(result.exit).toBe('untrusted');
    expect(rows.find(r => r.unit === 'post-impl')?.why ?? '').not.toContain('REFUSE cell');
  }, 60_000);
});
