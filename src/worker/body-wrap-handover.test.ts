import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareHandover, runBodyWrap } from './body-wrap.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { readFileSync } from 'node:fs';

test('prepare accepts only a bounded note for the exact starting commit and goal', () => {
  const root = mkdtempSync(join(tmpdir(), 'prepare-handover-'));
  const git = (args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git(['init', '-q']); git(['commit', '-q', '--allow-empty', '-m', 'base']);
    const head = git(['rev-parse', 'HEAD']).trim(), prefix = 'refs/elanous-resume/';
    const ref = `${prefix}G1/${head.slice(0, 12)}.note`;
    const read = () => prepareHandover(git, 'G1', prefix);
    const write = (text: string, parent = head) => {
      const note = git(['commit-tree', `${head}^{tree}`, '-p', parent, '-m', text]).trim();
      git(['update-ref', ref, note]);
    };
    expect(read().reason).toBe('absent');
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'a plan' }));
    expect(read()).toMatchObject({ reason: 'accepted', note: { goal: 'G1', plan: 'a plan' } });
    expect(read()).toEqual(read());
    write('not json'); expect(read().reason).toBe('broken or goal mismatch');
    write(JSON.stringify({ v: 1, goal: 'G2', plan: 'other' })); expect(read().reason).toBe('broken or goal mismatch');
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'x'.repeat(5000) })); expect(read().reason).toBe('oversized');
    const other = git(['commit-tree', `${head}^{tree}`, '-m', 'other']).trim();
    write(JSON.stringify({ v: 1, goal: 'G1', plan: 'old' }), other); expect(read().reason).toBe('commit mismatch');
    expect(prepareHandover(() => { throw Error('read failed'); }, 'G1', prefix).reason).toBe('unreadable');
    expect(prepareHandover(git, '../G1', prefix).reason).toBe('invalid goal or note prefix');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runBodyWrap failure reason identifies last specific self-check refusal, limit, and attempt history', async () => {
  const reasons = [
    'self-check: cut "fix" stayed green without the change\nCommit your work;',
    'self-check: cut "unread" stayed green without the change\nCommit your work;',
    'self-check: callers missing for src/worker/body-wrap.ts#runBodyWrap\nCommit your work;',
  ];
  let checks = 0;
  const result = await runBodyWrap({
    acts: ['continue'],
    record: () => {},
    step: async name => (name === 'check' ? (reasons[checks++] ?? reasons.at(-1)!) : null),
    repair: async () => null,
  });
  expect(result.ok).toBe(false);
  expect(result.limit).toBe('same');
  expect(result.repairs).toBe(2);
  expect(result.why).toContain('limit reached: «continue» 2 times for self-check');
  expect(result.why).toContain('last: self-check: callers missing for src/worker/body-wrap.ts#runBodyWrap');
  expect(result.why).toContain('tried: ');
  expect(result.why).toContain('self-check: cut "fix" stayed green without the change');
  expect(result.why).toContain('self-check: cut "unread" stayed green without the change');
});
test('registered continuation-limit proof preserves the existing repair', async () => {
  const id = 'CASE-REPAIR-126D4E4D-14498-1-REST-OPEN';
  const stem = 'src/ux-sim/worlds';
  const pack = Bun.YAML.parse(readFileSync(`${stem}/packs/supervisors/case-repair-126d4e4d-14498-1-rest-open.yaml`, 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/case-repair-126d4e4d-14498-1-rest-open.ts' }] });
  const table = JSON.parse(readFileSync(`${stem}/expect/supervisors/case-repair-126d4e4d-14498-1-rest-open.json`, 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const stateRoot = mkdtempSync(join(tmpdir(), 'body-wrap-rest-open-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot, runId: 'body-wrap-rest-open', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 240000);
