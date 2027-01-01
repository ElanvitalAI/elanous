// 12-25 03:54 the places for the check before a landing went from 28 back to 8, because a four-hour value had ended. The ask went to the owner of the key,
// GATE-DESK, which is a part of the system and answers no mail. OP had written the value and heard nothing, and 78 checks stood in line. The real write door, ledger, registry, hourly audit, mail store and command. Stand-ins: the clock.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLandTrainCommand } from '../../../cli/land-train-cli.js';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { postIncidentMail } from '../../../kit/incident/live.js';
import { showRows } from '../../../kit/ops-values/door.js';
import { resetOpsValuesMemo, setOpsValue } from '../../../kit/ops-values/live.js';
import { livePaths } from '../../../land-graph/train/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const KEY = 'stage-slots.yaml#stages.cheap-check.ceiling', HOUR = 3_600_000; // not-policy: unit conversion
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'OPS-VALUE-LAST-CALL', title: 'Whoever wrote a value hears of its end before it falls back to the default', async run({ universeRoot, recorder }) {
  const end = Date.parse('2099-01-01T20:00:00.000Z'), stateRoot = universeRoot, previous = process.env.ELANOUS_STATE_DIR, source = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = stateRoot; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; resetOpsValuesMemo();
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true }); writeFileSync(join(stateRoot, 'land-graph', 'train.jsonl'), '');
  const store = openMsgStore(join(stateRoot, 'mail.db')); let shut = false;
  const put = async (value: string, untilMs: number) => { if (!(await setOpsValue({ key: KEY, value, by: 'OP', why: 'synthetic measurement', untilMs }, { stateRoot, now: new Date(end - 48 * HOUR) })).ok) throw new Error('the value was not written'); };
  const audit = (nowMs: number) => { runAudit({ stateRoot, nowMs, run: () => ({ rc: 0, out: 'ok' }), incidents: null,
    expiryMail: (key, to, body, deadlineAt) => !shut && postIncidentMail(store, { from: 'LANDING-AUDIT', key, to, body, meta: { actionRequired: true, deadlineAt } }).fresh }); return letters().length; };
  const letters = () => store.listByRecipient('OP', 0, 50).filter(m => m.body.includes(KEY)).map(m => m.body);
  const env = { ...process.env, ELANOUS_STATE_DIR: stateRoot, LAND_TRAIN_QUEUE: join(stateRoot, 'land-graph', 'queue') };
  const table = async (nowMs: number) => { let said = ''; const land = new Command('land').exitOverride(); registerLandTrainCommand(land, {
    paths: () => livePaths(env), env, github: { listPrs: async () => [], prNow: async () => null, heads: () => new Map(), head: () => null, view: () => ({ ok: false, stdout: Buffer.from('') }) }, now: () => nowMs, print: l => { said += l; } }); await land.parseAsync(['train', 'status'], { from: 'user' }); return said; };
  try {
    await put('28', end); const early = audit(end - 25 * HOUR);
    shut = true; const closed = audit(end - 24 * HOUR); shut = false;
    const told = audit(end - 23 * HOUR), again = audit(end - 22 * HOUR), before = await table(end - HOUR), after = await table(end + 2 * HOUR), old = await table(end + 30 * HOUR);
    const row = showRows({ stateRoot, now: new Date(end + 2 * HOUR) }).rows.find(r => r.key === KEY)!, first = letters()[0] ?? '';
    await put('8', end); const same = audit(end - 2 * HOUR);           // the default itself: nothing goes back
    await put('16', end); const missed = audit(end + HOUR / 2);         // the hour before was missed: it is told that it went back
    const got = { early, closed, told, again, same, missed, first: first.slice(0, 400), went: letters().some(l => l.includes(`${KEY} = 16 · ended 2099-01-01T20:00:00.000Z · it went to 8 by itself`)), before: before.includes(KEY), after: after.includes(`${KEY} went back to its default 8 at 2099-01-01T20:00:00.000Z (was 28)`), old: old.includes(KEY), source: row.source, effective: row.effective };
    recorder.event('ops-value.last-call', got);
    return early === 0 && closed === 0 && told === 1 && again === 1 && same === 1 && missed === 2 && got.went && /= 28 · ends 2099-01-01T20:00:00.000Z · it goes to 8 by itself/.test(first) && !got.before && got.after && !got.old && row.source === 'expired' && row.effective === 8
      ? { ok: true } : { ok: false, reason: 'a value fell back to its default without a word', diff: JSON.stringify(got) };
  } finally { store.close(); if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
    if (source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = source; resetOpsValuesMemo(); }
} }];
