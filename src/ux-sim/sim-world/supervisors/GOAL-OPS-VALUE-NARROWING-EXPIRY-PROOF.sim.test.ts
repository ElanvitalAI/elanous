// OPS-EXPIRY-ASKS (12-23: fixed_pads_max went from 3 back to 1 at 15:39; its owner had been told six hours before, as information nobody has to
// answer, and the paid servers stood idle). The real write door, ledger, registry, hourly landing audit and mail store. Stand-ins: the clock and
// the audit's outside doors.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { postIncidentMail } from '../../../kit/incident/live.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { openMsgStore, type MsgStore } from '../../../msg/msg-store.js';

const PADS = 'resource-readiness.yaml#placement.fixed_pads_max', PLACE = 'resource-readiness.yaml#placement.actions.fleet-goal.';
const at = (time: string) => Date.parse(`2099-01-01T${time}:00Z`);   // the clock of every case; the value ends at 20:00
const until = at('20:00');
let root: string, store: MsgStore, shut: boolean;
const prev = process.env.ELANOUS_STATE_DIR;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ops-expiry-')); process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo(); shut = false;
  mkdirSync(join(root, 'land-graph')); writeFileSync(join(root, 'land-graph', 'train.jsonl'), '');
  store = openMsgStore(join(root, 'mail.db'));
});
afterEach(() => { store.close(); rmSync(root, { recursive: true, force: true }); if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; resetOpsValuesMemo(); });

const put = async (key: string, value: string, by = 'GUARDIAN', untilMs: number | null = until) => expect((await setOpsValue({ key, value, by, why: 'measured', untilMs }, { stateRoot: root })).ok).toBe(true);
/** One hourly audit → the line it wrote. */
function hour(at: number) {
  runAudit({ stateRoot: root, nowMs: at, run: () => ({ rc: 0, out: 'ok' }), incidents: null, expiryMail: (key, to, body, deadlineAt) =>
    !shut && postIncidentMail(store, { from: 'LANDING-AUDIT', key, to, body, meta: { actionRequired: true, deadlineAt } }).fresh });
  return readAudits(root).at(-1)!.ops_expiry;
}
const asks = () => store.listByRecipient('GUARDIAN', 0, 50).filter(m => m.body.includes('[OPS-VALUES]'));

test('C1 · the owner of a value that goes back to less is asked once, and the hour record shows it before and after it ends', async () => {
  await put(PADS, '3');
  expect(hour(until - 25 * 3_600_000)).toBeUndefined(); expect(asks()).toEqual([]);
  expect(hour(at('15:00'))).toBeUndefined();
  expect(asks()).toHaveLength(1);
  expect(asks()[0]).toMatchObject({ intent: 'request', needsAck: true, deadlineAt: new Date(until).toISOString() });
  expect(asks()[0]!.body).toContain(`from 3 to 1`); expect(asks()[0]!.body).toContain(`eln ops-value set '${PADS}' '3'`);
  const line = { key: PADS, value: 3, after: 1, owner: 'GUARDIAN', until: new Date(until).toISOString(), narrower: true };
  expect(hour(at('19:44'))).toEqual([{ ...line, ended: false }]);
  expect(hour(at('20:44'))).toEqual([{ ...line, ended: true }]);
  expect(hour(at('21:44'))).toBeUndefined();
  expect(asks()).toHaveLength(1);
});

test('C2 · where smaller means more room, going back to a larger value is asked about, and going back to a smaller one is not', async () => {
  await put(`${PLACE}body_gib.codex-mission`, '3');   // default 8: fewer missions fit after it
  await put(`${PLACE}body_gib.subagent`, '4');        // default 2: more fit after it
  const lines = hour(at('19:30'));
  expect(Array.isArray(lines)).toBe(true);
  if (!Array.isArray(lines)) throw new Error(`expected ops_expiry array, got ${JSON.stringify(lines)}`);
  expect([...lines].map(l => [l.key, l.value, l.after, l.narrower]).sort())
    .toEqual([[`${PLACE}body_gib.codex-mission`, 3, 8, true], [`${PLACE}body_gib.subagent`, 4, 2, false]]);
  expect(asks()).toHaveLength(1);
  expect(asks()[0]!.body).toContain(`${PLACE}body_gib.codex-mission goes back from 3 to 8`);
});

test('C3 · a switch or a list that is on and goes back to off is asked about a day before; one that is off now is not', async () => {
  const cause = 'fleet-conductor.yaml#board.cause_first.on', runs = 'goal-to-main.yaml#runs_at_once', folders = 'host-room.yaml#test_folders_host';
  await put(cause, 'true', 'TC'); await put(runs, '2', 'OP'); await put(folders, 'worker-one'); await put('warm-pool-keeper.yaml#enabled', 'false');
  await put('fleet-conductor.yaml#mix.stage_share', '{"impl":0.5,"repair":0.5}', 'OP');
  hour(until - 23 * 3_600_000);
  const to = (who: string) => store.listByRecipient(who, 0, 50).filter(m => m.body.includes('[OPS-VALUES]')).map(m => m.body);
  const tc = to('TC').sort();
  expect(tc).toEqual([expect.stringContaining(`${cause} goes back from true to false`), expect.stringContaining('mix.stage_share goes back from {"impl":0.5,"repair":0.5} to {}')]);
  expect(tc[0]).toContain('it is switched off'); expect(tc[0]).toContain(`set '${cause}' 'true' --by TC`);
  expect(to('OP')).toEqual([expect.stringContaining(`${runs} goes back from 2 to 0`)]);
  expect(asks().map(m => m.body)).toEqual([expect.stringContaining(`${folders} goes back from worker-one to none`)]);
});

test('E1 · an expiry that gives more is only written down; a value with no end is not even that', async () => {
  await put(`${PLACE}batches_max`, '2'); await put(`${PLACE}cores_per_batch`, '3', 'GUARDIAN', null);
  expect(hour(at('19:30'))).toEqual([expect.objectContaining({ key: `${PLACE}batches_max`, value: 2, narrower: false })]);
  expect(asks()).toEqual([]);
});

test('E2 · a mail door that was shut is tried again, even just after the end; a value written again is a new question', async () => {
  await put(PADS, '3'); shut = true; hour(at('19:30')); expect(asks()).toEqual([]);
  shut = false; hour(at('20:30')); expect(asks()[0]!.body).toContain('went back');
  await put(PADS, '4'); hour(at('19:40')); expect(asks()).toHaveLength(2);
});
