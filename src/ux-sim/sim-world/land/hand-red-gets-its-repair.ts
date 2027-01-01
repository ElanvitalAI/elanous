// HAND-RED-GETS-ITS-REPAIR. S: a PR was green in the light check and red in the check right before landing. C: that red was only written down; the line kept the old
// GREEN, and nobody repaired it (1 January: nine such PRs, the oldest for sixteen hours). A: a red of the PR's own tests or types takes this head off the line and
// asks for its repair once. A red that was not measured, and a held PR, change nothing.
// Real: the door's own function, the reader of the result, the holds, the queue file, the hand-over by the running train, the failure inbox. Given: the result file.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { repairOfRed } from '../../../cli/land-train-hand-cli.js';
import { handEvidenceDir } from '../../../land-graph/train/hand-green.js';
import { fileQueueStore, landTrainQueuePath } from '../../../land-graph/train/queue.js';
import { regateRepairs } from '../../../land-graph/train/regate-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './canary-doors.js';

const DOC = 50504, TEST = 50505;
const RED = 'ratchet=0 iso=0 changed=1 newfail=1 nt=1 [pe=0] [remote sim-spot 629s]', NAME = 'src/a.test.ts > adds two numbers';
const TYPE = "src/a.ts: error TS2353: Object literal may only specify known properties, and 'run' does not exist";
type Case = { pr?: number; line?: string; below?: string; head?: string; held?: boolean };
const CASES: Record<string, Case> = {
  ownTest: { below: `  NEW ${NAME}` },
  types: { line: `tsc-new ${TYPE}\t#1  [sim-spot tsgo]` },
  otherPr: { pr: TEST, below: `  NEW ${NAME}` },
  noBase: { line: 'ratchet=1 iso=0 changed=0 newfail=1 nt=24 [pe=0]', below: '  NEW scripts/ratchets/host-literals-new.test.ts > this tree adds no host literal against its merge base' },
  noName: {}, otherHead: { head: 'f'.repeat(12), below: `  NEW ${NAME}` }, held: { held: true, below: `  NEW ${NAME}` },
};
async function one(root: string, c: Case): Promise<unknown[]> {
  mkdirSync(root, { recursive: true });
  const w = await world(root, '100'), { stateRoot, ledgerFile } = w.paths, pr = c.pr ?? DOC, head = w.heads.get(pr)!;
  const file = landTrainQueuePath(stateRoot), line = (n: number): string => `${n}|p1 green-intake head=${w.heads.get(n)!.slice(0, 12)}`;
  mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${line(DOC)}\n${line(TEST)}\n`);
  if (c.held) writeFileSync(join(stateRoot, 'land-graph', 'holds.json'), JSON.stringify({ [pr]: { by: 'OP', reason: 'to be read first', at: new Date().toISOString() } }));
  const evidence = join(handEvidenceDir(stateRoot), `${pr}.red.out`); mkdirSync(dirname(evidence), { recursive: true });
  writeFileSync(evidence, `PKGS installed\n${pr} ${c.head ?? head.slice(0, 12)} RED ${c.line ?? RED} [main ${w.main()}]\n${c.below ?? ''}\n`);
  const said = [await repairOfRed(w.paths, pr, head, evidence), await repairOfRed(w.paths, pr, head, evidence)];
  await regateRepairs(stateRoot, file, fileQueueStore(file), () => {}, Date.now).flush();
  const inbox = join(stateRoot, 'failure-inbox.jsonl'), rows = existsSync(inbox) ? readFileSync(inbox, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { ref?: string; head?: string; cls?: string; evidence?: string }) : [];
  const waits = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => Number(l.split('|')[0])), told = existsSync(ledgerFile) ? (readFileSync(ledgerFile, 'utf8').match(/train\.queue-drop/g) ?? []).length : 0;
  return [said, waits, told, [...new Set(rows.filter(r => r.ref === String(pr)).map(r => `${r.head === head} ${r.cls} ${r.evidence}`))]];
}
const again = 'none: asked for before, or the line is busy', stays = (why: string): unknown[] => [[`none: ${why}`, `none: ${why}`], [DOC, TEST], 0, []];
const WANT: Record<string, unknown[]> = {
  ownTest: [['asked for', again], [TEST], 1, [`true baseline-failing-focused ${JSON.stringify([NAME])}`]],
  types: [['asked for', again], [TEST], 1, [`true tsc ${JSON.stringify([TYPE])}`]],
  otherPr: [['asked for', again], [DOC], 1, [`true baseline-failing-focused ${JSON.stringify([NAME])}`]],
  noBase: stays('the result names no failing test of its own'), noName: stays('the result names no failing test of its own'),
  otherHead: stays('the result is not a RED of this head'), held: stays('it is held'),
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'HAND-RED-GETS-ITS-REPAIR', title: 'A pull request that is red right before landing gets its repair, also when its light check was green', async run(ctx) {
  const got: Record<string, unknown> = {};
  for (const [name, c] of Object.entries(CASES)) got[name] = JSON.parse(JSON.stringify(await one(join(ctx.universeRoot, name), c).catch(e => String(e).slice(0, 300))));
  ctx.recorder.event('land.hand-red', got);
  const wrong = Object.keys(WANT).filter(k => JSON.stringify(got[k]) !== JSON.stringify(WANT[k]));
  return wrong.length ? simWorldFailure(JSON.stringify(Object.fromEntries(wrong.map(k => [k, { got: got[k], want: WANT[k] }]))), `not as said: ${wrong.join(', ')}`) : { ok: true };
} }];
