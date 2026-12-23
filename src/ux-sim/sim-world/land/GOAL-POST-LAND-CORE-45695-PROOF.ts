import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { appendRepairRow, loadRepairPolicy, POLICY_PATH, readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import { sweepMainCellLinks } from '../../../land-graph/main-cell-link.js';
import { boardRecordPath, type BoardRecord } from '../../../release-loop/current-board.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export async function runRepairLandingProof(root: string) {
  const policy = loadRepairPolicy();
  if (!policy?.needsRebuildAfter) throw new Error('repair exhaustion policy unavailable');
  const { base, seat } = parse(readFileSync(POLICY_PATH, 'utf8')).repair_lane.rebuild;
  const version = '0.0.1';
  const cell = 'PROOF-REPAIR-LANDING';
  const now = new Date();
  const at = now.toISOString();
  const cli = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  const bin = join(root, 'bin');
  const github = join(root, 'github.json');
  const calls = join(root, 'github.jsonl');
  const gh = join(bin, 'gh');
  for (const dir of [home, repo, bin]) mkdirSync(dir, { recursive: true });
  const gitPath = Bun.which('git');
  if (!gitPath) throw new Error('git unavailable');
  // A local Git fixture and no ssh on PATH keep the repair tick off remote hosts.
  symlinkSync(gitPath, join(bin, 'git'));
  const env = { HOME: home, PATH: bin, GH_REPO: 'fixture/landing', GIT_CONFIG_NOSYSTEM: '1',
    ELANOUS_TRACK: seat, LAND_GRAPH_GH: gh, FIXTURE_GH_DATA: github, FIXTURE_GH_CALLS: calls };
  const run = (argv: string[]) => {
    const out = Bun.spawnSync(argv, { cwd: repo, env });
    if (out.exitCode !== 0) throw new Error(out.stderr.toString() + out.stdout.toString());
    return out.stdout.toString().trim();
  };
  run(['git', 'init', '-q', '-b', base]);
  writeFileSync(join(repo, 'fixture.txt'), 'fixture\n');
  run(['git', 'add', 'fixture.txt']);
  run(['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture']);
  run(['git', 'remote', 'add', 'origin', repo]);
  const head = run(['git', 'rev-parse', 'HEAD']);
  const original = { number: 1, headRefOid: head, baseRefName: base, state: 'OPEN', isDraft: false,
    title: cell, body: `칸: ${cell}`, headRefName: 'fixture-original' };
  const replacement = { ...original, number: 2, headRefName: 'fixture-replacement' };
  const boardPath = boardRecordPath(root);
  mkdirSync(dirname(boardPath), { recursive: true });
  const board: BoardRecord = { current: version, previous: null, flippedAt: at, by: seat, cause: 'isolated repair proof', seq: 1 };
  writeFileSync(boardPath, JSON.stringify(board));
  const source = resolve(import.meta.dir, '../../..');
  run([process.execPath, '-e', `
    import { setElanousConfigDir } from ${JSON.stringify(join(source, 'elanous-config-dir.ts'))};
    import { addItem } from ${JSON.stringify(join(source, 'release-loop/checklist.ts'))};
    setElanousConfigDir(${JSON.stringify(root)});
    addItem(${JSON.stringify(version)}, { id: ${JSON.stringify(cell)}, title: ${JSON.stringify(cell)} });
  `]);
  await sweepMainCellLinks({
    stateRoot: root, now: () => now, checklist: () => ({ version, items: [{ id: cell, status: 'yellow' } as ChecklistItem] }),
    listMerged: () => [{ number: replacement.number, head, base, title: cell, body: replacement.body,
      state: 'MERGED', draft: false, author: seat, files: [], mergedAt: at }],
    attach: () => {}, post: () => {},
  });
  for (let i = 0; i < policy.needsRebuildAfter; i++) {
    appendRepairRow(root, { at, pr: original.number, head, result: 'rework', why: 'fixture conflict' });
  }
  writeFileSync(calls, '');
  writeFileSync(gh, `#!${process.execPath}
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FIXTURE_GH_CALLS, JSON.stringify(args) + '\\n');
const { original, replacement } = JSON.parse(readFileSync(process.env.FIXTURE_GH_DATA, 'utf8'));
if (args[0] === 'api' && args[1] === 'graphql') {
  console.log(JSON.stringify({ data: { repository: { ['p' + original.number]: {
    headRefOid: original.headRefOid, files: { nodes: [{ path: 'fixture.txt' }], pageInfo: { hasNextPage: false } },
  } } } }));
  process.exit(0);
}
if (args[0] === 'api' && args[1] === '-X') { // a close is a comment and a PATCH, both by REST
  process.exit(args[3].endsWith('/issues/' + original.number + '/comments') || args[3].endsWith('/pulls/' + original.number) && args.includes('state=closed') ? 0 : 2);
}
if (args[0] !== 'pr') process.exit(2);
switch (args[1]) {
  case 'list': console.log(JSON.stringify([original])); break;
  case 'view': {
    const pr = [original, replacement].find(row => row.number === Number(args[2]));
    if (!pr) process.exit(2);
    console.log(JSON.stringify(pr));
    break;
  }
  case 'comment': if (Number(args[2]) !== original.number) process.exit(2); break;
  default: process.exit(2);
}
`, { mode: 0o755 });
  const tick = (state: 'OPEN' | 'MERGED') => {
    writeFileSync(github, JSON.stringify({ original, replacement: { ...replacement, state } }));
    const output = run([process.execPath, cli, '--config-dir', root, 'land', 'repair', 'run', '--json']);
    const result = JSON.parse(output.split('\n').at(-1)!) as { rebuildActions: { action: string; evidence: string }[] };
    const argv = readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
    const rows = readRepairRows(root).filter(row => row.pr === original.number && row.head === head && row.result === 'needs-rebuild');
    return {
      actions: result.rebuildActions.map(row => row.action),
      evidence: result.rebuildActions.map(row => row.evidence),
      views: argv.filter(args => args[1] === 'view' && Number(args[2]) === replacement.number).length,
      closes: argv.filter(args => args[2] === 'PATCH' && args[3]?.endsWith(`/pulls/${original.number}`) && args.includes('state=closed')).length,
      comments: argv.filter(args => args[1] === 'comment' && Number(args[2]) === original.number && args[4]?.includes('needs-rebuild')).length,
      ledger: rows.map(row => 'rebuildGoal' in row ? 'submission' : row.why.includes('needs-rebuild') ? 'notice' : 'other'),
      queued: listHarnessQueue({ root }).filter(row => row.input.includes(`PR #${original.number}`)).length,
    };
  };
  const first = tick('OPEN');
  const retry = tick('OPEN');
  const merged = tick('MERGED');
  const checked = first.views === 1 && retry.views === 2 && merged.views === 3;
  const open = first.closes === 0 && first.actions.join() === 'queued' && first.queued === 1 && first.ledger[0] === 'submission';
  const noticed = first.comments === 1 && first.ledger.join() === 'submission,notice';
  const once = retry.closes === 0 && retry.actions.length === 0 && retry.comments === 1
    && retry.queued === 1 && retry.ledger.join() === first.ledger.join();
  const closed = merged.closes === 1 && merged.actions.join() === 'closed' && merged.evidence[0]?.includes(`#${replacement.number}`)
    && merged.comments === retry.comments && merged.queued === 1;
  return { checked, open, noticed, once, closed, first, retry, merged };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45695-PROOF',
  title: 'Repair CLI verifies landing and records one exhaustion notice after rebuild submission',
  async run(ctx) {
    const { checked, open, noticed, once, closed, ...trace } = await runRepairLandingProof(ctx.universeRoot);
    ctx.recorder.event('repair-lane.rebuild-or-close', { checked, open, noticed, once, closed, ...trace });
    return checked && open && noticed && once && closed
      ? { ok: true }
      : { ok: false, reason: 'repair CLI landing or exhaustion notice differed', diff: JSON.stringify(trace) };
  },
}];
