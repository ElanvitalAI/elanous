import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// Synthetic historical rows enter the real CLI and persisted checklist writer in an isolated child.
const script = String.raw`
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { registerFailureCommands } from './src/cli/fail-cli.ts';
import { listChecklist } from './src/release-loop/checklist.ts';
import { elanGoalContract } from './src/kit/fleet-conductor/external-goal.ts';
const root = process.argv[1], version = '0.4.23';
setElanousConfigDir(root);
process.env.ELANOUS_STATE_DIR = root;
process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
const boardDir = join(root, 'release', version);
mkdirSync(boardDir, { recursive: true });
const cell = (name, extra = {}) => ({ id: 'FU-RECOVERY-' + name, title: name,
  status: 'yellow', evidence: 'Original evidence', updatedBy: 'fixture', updatedAt: '2026-12-20T00:00:00Z', ...extra });
const items = [cell('closed'), cell('open'), cell('missing'), cell('alias'), cell('canonical'),
  cell('contract', { contract: elanGoalContract('FU-RECOVERY-contract', 'Prove recovery', { edge: 'The worker stops again', event: 'The worker is asked for its result' }) }),
  cell('invalid'), cell('signed', { status: 'green' }), cell('ambiguous'),
  { ...cell('unrelated'), id: 'UNRELATED' }];
// Exercise a full historical-sized batch without deriving expected verdicts from the classifier.
for (let i = 0; i < 64; i++) items.push(cell('batch-' + i));
writeFileSync(join(boardDir, 'checklist.json'), JSON.stringify({ version, items, history: [] }));
const failure = (id, extra = {}) => ({ id, kind: 'other', line: 'Synthetic failure', count: 1,
  submitted: 1, status: 'new', ...extra });
const closed = { status: 'closed', closed: 2, proof: 'test green isolated receipt' };
const inbox = [failure('closed', closed), failure('open', { kind: 'host', owner: 'HEAL' }),
  failure('alias', { cell: 'FU-RECOVERY-canonical' }), failure('contract', closed),
  failure('invalid', { status: 'closed', closed: 2 }), failure('ambiguous'),
  failure('other-incident', { cell: 'FU-RECOVERY-ambiguous' })];
for (let i = 0; i < 64; i++) inbox.push(failure('batch-' + i, closed));
writeFileSync(join(root, 'failure-inbox.jsonl'), inbox.map(r => JSON.stringify(r)).join('\n'));
let output;
const log = console.log;
console.log = text => { output = JSON.parse(text); };
const run = async v => {
  const cli = new Command(); registerFailureCommands(cli);
  await cli.parseAsync(['fail', 'backlog-sweep', '--version', v], { from: 'user' });
};
await run(version);
assert.equal(output.length, 73);
const verdict = id => output.find(r => r.cell === 'FU-RECOVERY-' + id);
assert.equal(verdict('closed').verdict, 'resolved');
assert.equal(verdict('closed').outcome, 'done');
assert.equal(verdict('open').handoff, 'HEAL');
assert.equal(verdict('open').verdict, 'repair');
assert.equal(verdict('alias').verdict, 'duplicate');
assert.match(verdict('alias').evidence, /canonical cell FU-RECOVERY-canonical/);
assert.equal(verdict('contract').handoff, 'JUDGE-BUTLER');
assert.equal(verdict('invalid').verdict, 'repair');
assert.equal(verdict('missing').verdict, 'repair');
assert.match(verdict('ambiguous').evidence, /Ambiguous/);
const after = listChecklist(version);
assert.equal(after.items.filter(i => i.status === 'done').length, 65);
assert.equal(after.items.find(i => i.id === 'FU-RECOVERY-contract').status, 'yellow');
assert.equal(after.items.find(i => i.id === 'FU-RECOVERY-alias').status, 'yellow');
assert.equal(after.items.find(i => i.id === 'UNRELATED').evidence, 'Original evidence');
assert(after.items.every(i => i.evidence.startsWith('Original evidence')));
await run(version);
const stable = JSON.stringify(listChecklist(version));
await run(version);
assert.equal(JSON.stringify(listChecklist(version)), stable);
await assert.rejects(() => run('0.0.0'), /No FU-RECOVERY cells observed/);
console.log = log;
log(JSON.stringify({ cells: 73, done: 65, contract: 'judge retained', duplicate: 'retained' }));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-PROOF',
  title: 'Recovery backlog records each verdict and closes only evidenced legacy resolutions',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 45_000,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    ctx.recorder.event('recovery.backlog', { status: result.status, receipt: result.stdout });
    return result.status === 0 ? { ok: true } : { ok: false, reason: 'backlog-contract', diff: result.stderr };
  },
}];
