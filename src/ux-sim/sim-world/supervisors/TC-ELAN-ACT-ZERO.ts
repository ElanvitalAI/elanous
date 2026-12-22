// Done when: the shipped TC organ, on a count breach (seat_cells_waiting > 200) its DSP row does not move, climbs its declared ladder
// within the organ window — DSP → GUARDIAN → OP — and every rung is woken by one request line (the node reports «acted»), never 1440 min
// of silence on a row nobody else reads.
// S: 12-19 07:2x live — tc-super-agent «acted-0: 184분 동안 행동 0 (규칙 계획 0)» · seat_cells_waiting 323 > 200 · the front-red row to
//    DSP had due = +1440 min (the wait target, used for a count breach too) and succession [TC] (itself) · its no-effect pick left the
//    brain's table · the brain named «scale-dispatch» 22× (an unpickable idle organ).
// C: nothing moved for a day: the only act (prescribe once per head) was spent, the ladder clock never ran, a hand-off had no reader.
// Q: the smallest declared change that makes TC's own walk act again on the same breach, without the brain?
// A: organ.yaml form.rx_due_min (one owner window) ⊕ form.rx_ladder [GUARDIAN] → the shared sweep climbs on its due · each climb posts
//    one request line to the new actor (key = row ⊕ step · once) and counts as the organ node's act · a row written before the ladder
//    (chain [TC] · 1440 min) is READ on the ladder by the sweep (legacyLadderView · no rewrite — its physical migration is an EDGE cell).
// Real: loadOrgans (shipped tc organ.yaml) · observeCoordinatorOrgan · the elan-ledger sweep · features.sqlite seat-cells source.
// Real: the organ node itself (kind runner elan-organ.observe — its acted is what the tick records).
// Fake (edge only): the mail port (a keyed store · one scripted failure) · owner liveness off (no gate — the ladder is the subject) ·
// stage / sub facts absent (unmeasured).
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prescriptionsPath, wakeDutyPath, type CoordinatorObservation, type OrganMailPort, type WakeDuty } from '../../../kit/elan-organ/coordinator-observe.js';
import { elanOrganObserveWith } from '../../../loop-agent/v3/kind-runners.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { rxFilePort } from '../../../kit/elan-ledger/rx.js';
import { loadOrgans, type OrganSpec } from '../../../kit/elan-organ/spec.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = new Date('2026-12-19T00:00:00.000Z');
const at = (min: number): Date => new Date(T0.getTime() + min * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** 230 TC yellow cells on an uncut board (count breach 230 > 200) · the oldest waits 200 min (no wait breach — target 1440). */
function world(root: string): void {
  mkdirSync(join(root, 'release'), { recursive: true });
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, title TEXT NOT NULL, owner TEXT, kind TEXT, created_at TEXT NOT NULL);
    CREATE TABLE assignments (feature_id TEXT NOT NULL, version TEXT NOT NULL, status TEXT NOT NULL, owner TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, priority TEXT, PRIMARY KEY(feature_id, version));
    CREATE TABLE release_schedules (version TEXT PRIMARY KEY, cut_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL);`);
  db.run(`INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-20T19:00:00.000Z', '2026-12-10T00:00:00.000Z', 'sim')`);
  // The board is one fixture snapshot, like feature-store's atomic writes (#22721).
  db.transaction(() => {
    for (let i = 0; i < 230; i++) {
      const id = `TC-WAIT-${String(i).padStart(3, '0')}`; const since = at(-200 + i % 60).toISOString();
      db.run('INSERT INTO features VALUES (?, ?, ?, NULL, ?)', [id, id, 'TC', since]);
      db.run('INSERT INTO assignments VALUES (?, ?, ?, NULL, ?, ?, ?)', [id, '0.4.20', 'yellow', since, 'sim', 'P1']);
    }
  })();
  db.close();
}

type Line = { to: string; from: string; body: string; key: string };
/** the mail edge: a keyed store (a sent key answers false · like appendOnce) · `failFor` = addresses whose next ladder line fails once (GUARDIAN answers false · others throw) */
function mailEdge(failFor: Set<string> = new Set()) {
  const lines: Line[] = []; const other: Line[] = [];
  const port: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: (to, from, body, key) => {
    // OP 12-19: false = «not sent» (pending · sent again) · a throw likewise
    if (key.startsWith('rx-climb:') && failFor.delete(to)) { if (to === 'GUARDIAN') return false; throw new Error(`store busy (${to})`); }
    if (lines.some(l => l.key === key) || other.some(l => l.key === key)) return false;
    // the organ's other wake lines (sub-coordinator · stage rows of this empty world) are kept apart — the ladder lines are the subject
    (key.startsWith('rx-climb:') ? lines : other).push({ to, from, body, key }); return true;
  } };
  return { lines, port };
}
const shipped = (): OrganSpec[] => loadOrgans().flatMap(o => (o.spec ? [o.spec] : []));
/** the REAL organ node (kind runner elan-organ.observe) — its return value (acted · summary) is what the listed tick records */
async function node(root: string, min: number, mail: OrganMailPort, organs: OrganSpec[] = shipped()) {
  const r = await elanOrganObserveWith({ mail: () => mail, organs: () => organs, liveness: () => false })({ stateRoot: root, agentId: 'tc-super-agent', nowMs: at(min).getTime(), picks: [] });
  return { acted: r.acted === true, o: r.summary as CoordinatorObservation };
}
const latestOf = (root: string, id: string) => readRx(prescriptionsPath(root, 'tc')).find(r => r.id === id);

async function fresh(ctx: SimWorldScenarioContext, spec: OrganSpec): Promise<SimWorldScenarioOutcome | null> {
  const root = join(ctx.universeRoot, 'fresh'); mkdirSync(root, { recursive: true }); world(root);
  const { lines, port } = mailEdge();
  const t0 = await node(root, 0, port);
  const rx = t0.o.prescription;
  if (t0.o.outcome !== 'breach' || !rx || rx.actor !== 'DSP' || !t0.acted) return fail('t0: count breach → one front-red row to DSP (acted)', { outcome: t0.o.outcome, rx, acted: t0.acted });
  const dueMin = (Date.parse(rx.due) - at(0).getTime()) / 60_000;
  if (dueMin !== spec.form.rxDueMin) return fail('the count-breach row\'s due = form.rx_due_min (not the 1440-min wait target)', { dueMin });
  if (rx.succession.includes('TC') || rx.succession[0] !== 'GUARDIAN') return fail('the ladder never names TC itself · GUARDIAN first', rx.succession);
  const t1 = await node(root, 30, port);
  if (t1.acted || t1.o.climbed?.length || t1.o.woken?.length) return fail('t30: inside the owner window — no act', t1.o);
  const t2 = await node(root, spec.form.rxDueMin! + 1, port);
  if (latestOf(root, rx.id)?.actor !== 'GUARDIAN' || !t2.acted || !t2.o.climbed?.length) return fail('due passed → climbs to GUARDIAN · the node reports acted', { row: latestOf(root, rx.id), acted: t2.acted, o: t2.o.climbed });
  const g = lines.filter(l => l.to === 'GUARDIAN');
  if (g.length !== 1 || g[0]!.from !== 'TC' || !g[0]!.body.includes('seat_cells_waiting <= 200')) return fail('GUARDIAN gets one request line naming the verify', lines.map(l => `${l.to} ${l.key} ${l.body.slice(0, 120)}`));
  const t3 = await node(root, spec.form.rxDueMin! + 2, port);
  if (t3.acted || lines.filter(l => l.to === 'GUARDIAN').length !== 1) return fail('a re-tick on the same rung: no second line · no act', { acted: t3.acted, lines });
  const t4 = await node(root, spec.form.rxDueMin! + 1 + 31, port);
  if (latestOf(root, rx.id)?.actor !== 'OP' || !t4.acted || lines.filter(l => l.to === 'OP').length !== 1) return fail('the ladder reaches OP with one line', { row: latestOf(root, rx.id), lines });
  ctx.recorder.event('fresh', { dueMin, lines: lines.map(l => l.key) });
  return null;
}

const duties = (root: string): WakeDuty[] => { try { return readFileSync(wakeDutyPath(prescriptionsPath(root, 'tc')), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as WakeDuty); } catch { return []; } };
const dutyState = (root: string) => { const m = new Map<string, WakeDuty>(); for (const d of duties(root)) m.set(d.key, d); return m; };
/** r1c ②: no duty ends silently — every duty opened has a terminal record (sent · superseded · closed) once its row moved on */
const silentDuties = (root: string) => [...dutyState(root).values()].filter(d => d.status === 'pending');
/** drop TC cells until `left` remain (the hands took them) — the breach ends, the row's verify holds */
function drain(root: string, left: number): void {
  const db = new Database(join(root, 'release', 'features.sqlite'));
  db.run(`DELETE FROM assignments WHERE feature_id IN (SELECT feature_id FROM assignments ORDER BY feature_id DESC LIMIT (SELECT COUNT(*) - ${left} FROM assignments))`);
  db.close();
}

/** r1 m2 / r1c ②: the climb lands in the ledger, the send throws → the climb is still the act · the duty stays pending →
 *  (a) next tick on the same rung: exactly one line · (b) the row moved a rung first: «superseded» recorded, the new rung sent ·
 *  (c) the row closed first: «closed» recorded — no duty vanishes pending */
async function sendFails(ctx: SimWorldScenarioContext, spec: OrganSpec): Promise<SimWorldScenarioOutcome | null> {
  const due = spec.form.rxDueMin!;
  // (a) retry on the same rung
  {
    const root = join(ctx.universeRoot, 'send-fails'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge(new Set(['GUARDIAN', 'OP']));
    const id = (await node(root, 0, port)).o.prescription!.id;
    const t1 = await node(root, due + 1, port);
    if (latestOf(root, id)?.actor !== 'GUARDIAN' || !t1.acted || t1.o.woken?.length || lines.length) return fail('(a) climb tick: ledger handed to GUARDIAN · acted · no line (the port answered false)', { acted: t1.acted, o: t1.o.woken, lines });
    if (dutyState(root).get(`rx-climb:${id}#1`)?.status !== 'pending') return fail('(a) a false answer leaves the duty pending (not «sent»)', duties(root));
    const t2 = await node(root, due + 2, port);
    if (!t2.acted || lines.filter(l => l.to === 'GUARDIAN').length !== 1 || dutyState(root).get(`rx-climb:${id}#1`)?.status !== 'sent') return fail('(a) next tick: exactly one line · duty sent', { acted: t2.acted, lines, d: duties(root) });
    await node(root, due + 3, port);
    if (lines.filter(l => l.to === 'GUARDIAN').length !== 1) return fail('(a) then never again', lines);
    // the OP rung: the send throws on its climb tick → pending → the next tick sends exactly one line
    await node(root, due + 2 + 31, port);
    if (latestOf(root, id)?.actor !== 'OP' || lines.some(l => l.to === 'OP') || dutyState(root).get(`rx-climb:${id}#2`)?.status !== 'pending') return fail('(a) OP climb: the send threw → pending', { row: latestOf(root, id), lines, d: duties(root) });
    await node(root, due + 2 + 32, port);
    if (lines.filter(l => l.to === 'OP').length !== 1 || dutyState(root).get(`rx-climb:${id}#2`)?.status !== 'sent') return fail('(a) OP: next tick exactly one line', { lines, d: duties(root) });
  }
  // (b) the row climbs to OP before the GUARDIAN line got out
  {
    const root = join(ctx.universeRoot, 'send-superseded'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge(new Set(['GUARDIAN']));
    const id = (await node(root, 0, port)).o.prescription!.id;
    await node(root, due + 1, port);
    const t2 = await node(root, due + 1 + 31, port);
    const st = dutyState(root);
    if (latestOf(root, id)?.actor !== 'OP' || st.get(`rx-climb:${id}#1`)?.status !== 'superseded' || st.get(`rx-climb:${id}#2`)?.status !== 'sent'
      || !t2.o.wakeRetired?.some(x => x.endsWith('superseded')) || lines.some(l => l.to === 'GUARDIAN') || lines.filter(l => l.to === 'OP').length !== 1)
      return fail('(b) GUARDIAN duty recorded «superseded» · the OP rung sent once', { row: latestOf(root, id), d: duties(root), lines });
  }
  // (c) the hands take the cells before the line got out → the row verifies → the duty is recorded «closed»
  {
    const root = join(ctx.universeRoot, 'send-closed'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge(new Set(['GUARDIAN']));
    const id = (await node(root, 0, port)).o.prescription!.id;
    await node(root, due + 1, port);
    drain(root, 150);
    await node(root, due + 2, port);
    if (latestOf(root, id)?.status !== 'verified' || dutyState(root).get(`rx-climb:${id}#1`)?.status !== 'closed' || lines.length)
      return fail('(c) row verified → the pending duty recorded «closed» · no stale line', { row: latestOf(root, id)?.status, d: duties(root), lines });
  }
  // (d) r1d m2: the front-red cell goes green before the line got out → the row closes «done» (stale close) → the duty «closed» · 0 lines
  {
    const root = join(ctx.universeRoot, 'send-done'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge(new Set(['GUARDIAN']));
    const rx = (await node(root, 0, port)).o.prescription!;
    await node(root, due + 1, port);
    const db = new Database(join(root, 'release', 'features.sqlite'));
    db.run("UPDATE assignments SET status = 'green' WHERE feature_id = ?", [rx.unit.split('@')[0]!]); db.close();
    await node(root, due + 2, port);
    await node(root, due + 3, port);
    if (latestOf(root, rx.id)?.status !== 'done' || dutyState(root).get(`rx-climb:${rx.id}#1`)?.status !== 'closed' || lines.length)
      return fail('(d) cell done → row done → the pending duty recorded «closed» · 0 lines', { row: latestOf(root, rx.id)?.status, d: duties(root), lines });
  }
  for (const r of ['send-fails', 'send-superseded', 'send-closed', 'send-done']) {
    const left = silentDuties(join(ctx.universeRoot, r));
    if (left.length) return fail('no duty ends pending once its row moved on', { r, left });
  }
  ctx.recorder.event('send-fails', { ok: true });
  return null;
}

/** a front-red row handed to the organ itself (an old [TC] chain · its migration is TC-RX-LEGACY-LADDER-MIGRATE) wakes nobody */
async function selfRung(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome | null> {
  const root = join(ctx.universeRoot, 'self-rung'); mkdirSync(root, { recursive: true }); world(root);
  const { lines, port } = mailEdge();
  const p = prescriptionsPath(root, 'tc'); mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ kind: 'rx', id: 'tc:TC-OLD@0.4.20@2026-12-17T00:00:00.000Z', elan: 'TC', kpi: 'seat_cells_waiting', symptom: 's', actor: 'TC', door: 'd',
    due: at(30).toISOString(), verify: 'seat_cells_waiting <= 200', succession: ['TC', 'OP', 'DIRECTOR'], step: 1, status: 'handoff', at: at(-10).toISOString() })}\n`);
  await node(root, 0, port);
  if (lines.some(l => l.to === 'TC') || duties(root).some(d => d.to === 'TC')) return fail('no line · no duty to the organ itself', { lines, d: duties(root) });
  return null;
}

/** OP 12-19 (read-time interpretation · no rewrite): pre-ladder rows whose next rung is TC itself — (i) an open row with chain [TC] and the
 *  1440-min due, (ii) a hand-off already on TC — are read on the ladder by the sweep: the first tick past (at + rx_due_min) hands them to
 *  GUARDIAN with one line · no line to TC · the stored old lines stay byte-identical (only the sweep's hand-off line is appended) */
async function legacyRead(ctx: SimWorldScenarioContext, spec: OrganSpec): Promise<SimWorldScenarioOutcome | null> {
  const before = shipped().map(o => (o.id === 'tc' ? { ...o, form: { ...o.form, rxDueMin: undefined, rxLadder: undefined } } : o));
  for (const [name, ageMin, climb] of [['legacy-open', 90, false], ['legacy-self-handoff', 1500, true]] as const) {
    const root = join(ctx.universeRoot, name); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge();
    const old = (await node(root, -ageMin, port, before)).o.prescription!;
    if ((Date.parse(old.due) - at(-ageMin).getTime()) / 60_000 !== 1440 || old.succession[0] !== 'TC') return fail(`${name}: the pre-ladder row: due +1440 · chain [TC]`, old);
    if (climb) {
      await node(root, -ageMin + 1441, port, before);
      if (latestOf(root, old.id)?.actor !== 'TC' || latestOf(root, old.id)?.status !== 'handoff') return fail(`${name}: the old ladder handed the row to TC itself`, latestOf(root, old.id));
    }
    const p = prescriptionsPath(root, 'tc'); const stored = readFileSync(p, 'utf8');
    const t0 = await node(root, 0, port);
    const row = latestOf(root, old.id);
    if (row?.actor !== 'GUARDIAN' || row.status !== 'handoff' || !t0.acted || !t0.o.climbed?.some(c => c.startsWith(old.id)))
      return fail(`${name}: the first tick hands the old row to GUARDIAN (read on the ladder · acted)`, { row, acted: t0.acted, climbed: t0.o.climbed });
    if (lines.filter(l => l.to === 'GUARDIAN').length !== 1 || lines.some(l => l.to === 'TC')) return fail(`${name}: one line to GUARDIAN · none to TC`, lines);
    if (!readFileSync(p, 'utf8').startsWith(stored)) return fail(`${name}: the stored old lines are byte-identical (no rewrite)`, 'prefix changed');
    if (readRx(p).some(r => r.id.includes('#ladder')) || t0.o.prescribedNew) return fail(`${name}: no re-issue · no second front-red row`, { prescribedNew: t0.o.prescribedNew });
    await node(root, 1, port); await node(root, 2, port);
    if (lines.filter(l => l.to === 'GUARDIAN').length !== 1 || latestOf(root, old.id)?.actor !== 'GUARDIAN') return fail(`${name}: then nothing more`, { lines, row: latestOf(root, old.id) });
  }
  // ⑤ re-run idempotent · ⑧ two ticks overlapping: the same instant 3× in sequence, then 2 at once → one hand-off line · one mail
  {
    const root = join(ctx.universeRoot, 'legacy-rerun'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge();
    const old = (await node(root, -90, port, before)).o.prescription!;
    for (let i = 0; i < 3; i++) await node(root, 0, port);
    await Promise.all([node(root, 1, port), node(root, 1, port)]);
    const steps = readFileSync(prescriptionsPath(root, 'tc'), 'utf8').trim().split('\n').filter(l => l.includes(`"id":"${old.id}"`) && l.includes('"status":"handoff"'));
    if (steps.length !== 1 || lines.filter(l => l.to === 'GUARDIAN').length !== 1) return fail('rerun / overlap: one hand-off line · one GUARDIAN mail', { steps: steps.length, lines: lines.map(l => l.key) });
  }
  // ⑥ read failure → writes 0: an unreadable source leaves the old row on its stored clock (no re-reading) · no mail
  {
    const root = join(ctx.universeRoot, 'legacy-unreadable'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge();
    const old = (await node(root, -90, port, before)).o.prescription!;
    const p = prescriptionsPath(root, 'tc'); const stored = readFileSync(p, 'utf8').split('\n').filter(l => l.includes(`"id":"${old.id}"`)).join('\n');
    writeFileSync(join(root, 'release', 'features.sqlite'), 'not a database');
    const t = await node(root, 0, port);
    const after = readFileSync(p, 'utf8').split('\n').filter(l => l.includes(`"id":"${old.id}"`)).join('\n');
    if (after !== stored || lines.length || t.o.outcome !== 'unknown') return fail('unreadable source: the old row is untouched · no mail', { outcome: t.o.outcome, lines, changed: after !== stored });
  }
  // ⑨ the clock edge: read due = row at + rx_due_min — one minute before: nothing · one minute after: GUARDIAN
  {
    const root = join(ctx.universeRoot, 'legacy-due-edge'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge();
    const old = (await node(root, -(spec.form.rxDueMin! - 1), port, before)).o.prescription!;
    await node(root, 0, port);
    if (latestOf(root, old.id)?.actor !== 'DSP' || lines.length) return fail('due edge: 1 min before at + rx_due_min — no climb', { row: latestOf(root, old.id), lines });
    await node(root, 2, port);
    if (latestOf(root, old.id)?.actor !== 'GUARDIAN' || lines.filter(l => l.to === 'GUARDIAN').length !== 1) return fail('due edge: 1 min after — GUARDIAN', { row: latestOf(root, old.id), lines });
  }
  // ⑩ demand 0: the hands took the cells (230 → 150) before the due — the old row verifies · no climb · no mail · no «no effect»
  {
    const root = join(ctx.universeRoot, 'legacy-demand-zero'); mkdirSync(root, { recursive: true }); world(root);
    const { lines, port } = mailEdge();
    const old = (await node(root, -90, port, before)).o.prescription!;
    drain(root, 150);
    const t = await node(root, 0, port);
    if (latestOf(root, old.id)?.status !== 'verified' || lines.length || t.o.climbed?.length) return fail('demand 0: the old row verifies · nothing climbs', { row: latestOf(root, old.id)?.status, lines });
  }
  ctx.recorder.event('legacy-read', { ok: true });
  return null;
}

/** r1h (checklist ④⑦): a partial append injected at the ledger's file port (rxFilePort.append writes 40 bytes of the hand-off line, then
 *  throws) — no cut, no direct append. The next real tick closes the torn tail with a newline first: the hand-off is written whole and
 *  read back (GUARDIAN · one mail) and the fragment stays alone on its line. */
async function tornAppend(ctx: SimWorldScenarioContext, spec: OrganSpec): Promise<SimWorldScenarioOutcome | null> {
  const due = spec.form.rxDueMin!;
  const root = join(ctx.universeRoot, 'torn-append'); mkdirSync(root, { recursive: true }); world(root);
  const { lines, port } = mailEdge();
  const id = (await node(root, 0, port)).o.prescription!.id;
  const real = rxFilePort.append; let fragment = ''; let offset = -1;
  rxFilePort.append = (file, text) => {
    if (!fragment && text.includes(`"id":"${id}"`) && text.includes('"status":"handoff"')) {
      offset = readFileSync(file).length; fragment = text.slice(0, 40); real(file, fragment); throw new Error('disk full mid-write');
    }
    real(file, text);
  };
  let threw = false;
  try { await node(root, due + 1, port); } catch { threw = true; } finally { rxFilePort.append = real; }
  if (!fragment || !threw || latestOf(root, id)?.actor !== 'DSP') return fail('torn append: the hand-off write tore (fragment · throw) and the row reads as before', { fragment, threw, row: latestOf(root, id)?.actor });
  await node(root, due + 2, port);
  const raw = readFileSync(prescriptionsPath(root, 'tc')); const end = offset + Buffer.byteLength(fragment);
  if (latestOf(root, id)?.actor !== 'GUARDIAN' || lines.filter(l => l.to === 'GUARDIAN').length !== 1) return fail('torn append: the next tick writes the hand-off whole (GUARDIAN · one mail)', { row: latestOf(root, id), lines });
  if (raw.subarray(offset, end).toString() !== fragment || raw[end] !== 0x0a) return fail('torn append: the fragment stays alone on its line', raw.subarray(offset, end + 40).toString());
  return null;
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const spec = shipped().find(o => o.id === 'tc');
  if (!spec) return fail('the shipped tc organ loads', 'missing');
  if (!spec.form.rxLadder?.includes('GUARDIAN') || !spec.form.rxDueMin || spec.form.rxDueMin > 120)
    return fail('organ.yaml declares form.rx_due_min (≤ 2 h) ⊕ form.rx_ladder [GUARDIAN]', spec.form);
  for (const part of [fresh, sendFails, selfRung, legacyRead, tornAppend]) { const r = await part(ctx, spec); if (r) return r; }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'TC-ELAN-ACT-ZERO', title: 'TC 개수 위반 — 처방 기한 = 기관 창 · DSP → GUARDIAN → OP 사다리 · 단마다 요청 한 줄 · 행동 0 해소', run: scene },
];
