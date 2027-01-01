// The real cell maker and checklist door share only this scene's board.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousSync } from './src/instance/spawn-elanous.ts';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { guardedCard, twiceCard, causeCell } from './src/kit/fleet-conductor/cause-elsewhere.ts';
import { liveCellAdd, loadGoalSizePolicy } from './src/kit/fleet-conductor/core-edge-split.ts';
import { listChecklist } from './src/release-loop/checklist.ts';
const root = process.argv[1], failures = [], version = '9.9.9';
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': ' + JSON.stringify(seen)); };
const from = { pr: 123, id: 'REPAIR-123', version, priority: 'P1' };
const cause = { file: 'src/example/file.ts', why: 'the saved item is missing in the list' };
const cards = [guardedCard('CAUSE-GUARDED', cause, 'kept for a hand', from), twiceCard('CAUSE-TWICE', cause, { ...from, goal: 'FIRST-GOAL', first: { why: 'the list was empty', run: 'run-one' }, run: 'run-two' })];
const p = { ...loadGoalSizePolicy(), addArgv: ['the helper names the program', '--config-dir', root, 'release', 'checklist', 'add'] };
for (const card of cards) {
  let refusal = '';
  const result = liveCellAdd(card, p, { writeTemp: (name, text) => { const f = join(root, name); writeFileSync(f, text); return f; },
    spawn: (_bin, args, opts) => { const r = spawnElanousSync([...args, '--hq-override'], { stateDir: root, cwd: process.cwd(), env: opts.env, encoding: 'utf8', timeout: opts.timeoutMs }); return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }; }, refused: said => { refusal = said; } });
  const item = listChecklist(version).items.find(i => i.id === card.id);
  want(card.id + ' is accepted by the real door', result === 'added' && !!item, { result, refusal });
  want(card.id + ' keeps the proof line', item?.doneProof?.universe === 'test' && item?.doneProof?.command === 'eln release checklist history ' + card.id, item?.doneProof);
  want(card.id + ' stays a decision with its own words', item?.dispatchKind === 'decision' && item?.body === card.body, item);
}
const cell = causeCell('CAUSE-CODE', cause, from);
want('the promise names the file, what was seen and what is true when it is good again', cell.done.includes(cause.why) && cell.contract.core[0].claim.includes(cause.why) && cell.done === 'When its case is run on main, src/example/file.ts no longer causes this. Seen before the repair: the saved item is missing in the list', cell.done);
want('ordinary cause cells keep their contract and context', cell.kind === undefined && cell.contract.edges[0].case.includes(cause.file) && cell.body.includes(cause.why), cell);
const red = causeCell('CAUSE-RED', cause, { ...from, red: 'src/example/file.test.ts > works' });
want('a known red test remains in the promise', red.done.includes('src/example/file.test.ts > works') && red.done.includes(cause.why), red.done);
console.log(failures.join('\u2028'));
`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-FLEET-CARD-IS-TAKEN-BY-THE-DOOR', title: 'A fleet card reaches the board with its proof line',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
    const said = r.status === 0 ? r.stdout.trim() : `the scene stopped: ${r.stderr.slice(-2500)}`;
    return said ? { ok: false, diff: said } : { ok: true };
  },
}];
