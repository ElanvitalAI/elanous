// TC-ELAN-ACTS-ON-MAIL — the coordinator super Elans (TC · UX · MK) on the elan-sim tick door with inbound scene mail: each
// registered scene passes (requests → a fleet goal or a COS card · receipts and own mail never re-intaken · the wake bulletin seen ·
// a peer answering every receipt gets two, then silence). Expectations are literals.
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { registeredScenes, runElanSimFile, runElanSimScene } from './run.js';
import { parseElanSimScene } from './scene.js';

const REPO = resolve(import.meta.dir, '../../..');

// not-policy: these synthetic mails exercise the one configured cause while preserving each scene's original purpose.
const causeRefs: Record<string, readonly number[]> = {
  'TC-MAIL-TO-GOAL': [2, 4, 5, 6], 'TC-S01-MAIL-DRAIN': [13, 17], 'TC-S03-RX-NOT-SELF': [33],
  'TC-S07-RUNAWAY-CAP': [701, 702, 703, 704, 705, 706, 707, 708, 709, 710, 711, 712],
  'TC-S08-BRAIN-DOWN': [81], 'TC-E4-STAGE-RUNAWAY': [1401], 'UX-TRIGGER-EXCEPTION-ACK': [2103], 'MK-TRIGGER-EXCEPTION-ACK': [2103], 'MK-MAIL-TO-GOAL': [21],
};
async function runMailScene(agent: string, file: string) {
  const path = join(REPO, `src/ux-sim/elan-sim/scenes/${agent}/${file}.yaml`);
  const ids = causeRefs[file];
  if (!ids) return (await runElanSimFile(path, agent)).receipt!;
  const parsed = parseElanSimScene(readFileSync(path, 'utf8'), path);
  if (!parsed.scene) throw new Error(parsed.errors.join('; '));
  const scene = { ...parsed.scene, ticks: parsed.scene.ticks.map(t => ({ ...t, mail: t.mail?.map(m => ids.includes(m.id)
    ? { ...m, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] } : m) })) };
  const root = mkdtempSync(join(tmpdir(), 'organ-mail-cause-'));
  setElanousConfigDir(root);
  try { return await runElanSimScene(scene, { universeRoot: root }); }
  finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}

test('registered organ scenes: the mail scene per coordinator super Elan ⊕ the TC super Elan suite (TC-SUPER-ELAN §5)', () => {
  expect(['tc-super-agent', 'ux-super-agent', 'mk-super-agent'].map(a => registeredScenes(a).map(f => f.split('/').pop()))).toEqual([
    ['TC-E1-SUBCOORD-STALL-REROUTE.yaml', 'TC-E10-SUBCOORD-EVENT-BEAT.yaml', 'TC-E11-STAGE-PHASE-RETARGET.yaml', 'TC-E12-STAGE-STALE-FACTS.yaml', 'TC-E2-SUBCOORD-TARGET-SPLIT.yaml', 'TC-E3-RX-LADDER.yaml', 'TC-E4-STAGE-RUNAWAY.yaml', 'TC-E5-STAGE-BRAIN-DOWN.yaml', 'TC-E6-TESTRUN-FLEET-ZERO.yaml', 'TC-E7-UNMEASURED-NO-RX.yaml', 'TC-E8-SUBCOORD-KPI-MISJUDGE.yaml', 'TC-E9-SUBCOORD-TICK-STOP.yaml', 'TC-MAIL-TO-GOAL.yaml', 'TC-S01-MAIL-DRAIN.yaml', 'TC-S02-MACHINE-MAIL-NO-CELL.yaml', 'TC-S03-RX-NOT-SELF.yaml', 'TC-S04-REJECT-SIG-TO-REPAIR.yaml', 'TC-S05-REVIEW-PATTERN-CELL.yaml', 'TC-S06-STAGE-JAM-JUDGE.yaml', 'TC-S07-RUNAWAY-CAP.yaml', 'TC-S08-BRAIN-DOWN.yaml', 'TC-S09-COUNCIL-CARD.yaml', 'TC-S10-DECISION-TO-COS.yaml', 'TC-S11-TICK-STOP-DEPUTY.yaml', 'TC-S12-CONFORMITY-V2-REMOVED.yaml', 'TC-S13-PHASE-RETARGET.yaml'], ['UX-MAIL-RECEIPT-NO-LOOP.yaml', 'UX-TRIGGER-EXCEPTION-ACK.yaml'], ['MK-MAIL-TO-GOAL.yaml', 'MK-TRIGGER-EXCEPTION-ACK.yaml']]);
});

for (const [agent, file] of [['tc-super-agent', 'TC-MAIL-TO-GOAL'], ['tc-super-agent', 'TC-S01-MAIL-DRAIN'], ['tc-super-agent', 'TC-S02-MACHINE-MAIL-NO-CELL'], ['tc-super-agent', 'TC-S03-RX-NOT-SELF'], ['tc-super-agent', 'TC-S07-RUNAWAY-CAP'], ['tc-super-agent', 'TC-S08-BRAIN-DOWN'], ['tc-super-agent', 'TC-S10-DECISION-TO-COS'],
  // TC-STAGE-JAM-PRESCRIBE (T4 · A7): the first short stage → one machine-verified Rx to its owner · ladder · runaway · reroute · phase retarget
  ['tc-super-agent', 'TC-S06-STAGE-JAM-JUDGE'], ['tc-super-agent', 'TC-E11-STAGE-PHASE-RETARGET'], ['tc-super-agent', 'TC-E12-STAGE-STALE-FACTS'], ['tc-super-agent', 'TC-E1-SUBCOORD-STALL-REROUTE'],
  ['tc-super-agent', 'TC-E3-RX-LADDER'], ['tc-super-agent', 'TC-E4-STAGE-RUNAWAY'], ['tc-super-agent', 'TC-E5-STAGE-BRAIN-DOWN'],
  ['tc-super-agent', 'TC-E6-TESTRUN-FLEET-ZERO'], ['tc-super-agent', 'TC-E7-UNMEASURED-NO-RX'],
  // TC-SUBCOORD-WATCH: TC supervises its sub-coordinators on their own last ticks (misjudge · off-phase target · tick stop)
  ['tc-super-agent', 'TC-E2-SUBCOORD-TARGET-SPLIT'], ['tc-super-agent', 'TC-E8-SUBCOORD-KPI-MISJUDGE'], ['tc-super-agent', 'TC-E9-SUBCOORD-TICK-STOP'], ['tc-super-agent', 'TC-E10-SUBCOORD-EVENT-BEAT'], ['ux-super-agent', 'UX-TRIGGER-EXCEPTION-ACK'], ['mk-super-agent', 'MK-TRIGGER-EXCEPTION-ACK'], ['ux-super-agent', 'UX-MAIL-RECEIPT-NO-LOOP'], ['mk-super-agent', 'MK-MAIL-TO-GOAL']] as const) {
  test(`${file}: passes on the elan-organ.observe binder`, async () => {
    const x = await runMailScene(agent, file);
    expect([x.kind, x.verdict, x.expect.filter(e => !e.pass).map(e => e.why)]).toEqual(['elan-organ.observe', 'pass', []]);
  }, 60_000);
}

test('TC-MAIL-TO-GOAL: the receipts went to BRD once and GATE-DESK twice · DIRECTOR named nowhere', async () => {
  const x = await runMailScene('tc-super-agent', 'TC-MAIL-TO-GOAL');
  const mails = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => `${t.tick}:${e.to}`));
  expect(mails).toEqual(['1:BRD', '2:GATE-DESK', '3:GATE-DESK']);
  expect(JSON.stringify(x).includes('DIRECTOR')).toBe(false);
}, 60_000);

test('TC-S07-RUNAWAY-CAP: each intake targets the same cause cell', async () => {
  const x = await runMailScene('tc-super-agent', 'TC-S07-RUNAWAY-CAP');
  const goals = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'acted' && e.row === 'fleet-goal').map(e => e.detail));
  expect(goals.length).toBe(12);
  expect(goals.every(detail => detail.includes('TC-CAUSE-LANDING-PREGATE-REVIEW-1'))).toBe(true);
}, 60_000);

test('scene mail: a malformed mail entry is a parse error, never a guess', () => {
  const bad = parseElanSimScene('schema: elan-sim-scene@1\nid: X-BAD\nagent: tc-super-agent\nstart: "2026-12-12T00:00:00Z"\nticks: [{ mail: [{ id: 0, from: tc, body: 1 }] }]\nexpect: []\n');
  expect(bad.errors.some(e => e.includes('.mail must be a list of'))).toBe(true);
});

test('TC-S12-CONFORMITY-V2-REMOVED (SUPER-ELAN-GRADE-GATE): v2 deleted → the lint refuses · no body runs', async () => {
  const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-S12-CONFORMITY-V2-REMOVED.yaml'), 'tc-super-agent')).receipt!;
  expect([x.verdict, x.kind, x.expect.map(e => e.pass)]).toEqual(['pass', null, [true]]);
  expect(x.lint?.errors).toContain('grade super refused: G1 v2: block missing (kit/elan-grade · B1)');
}, 60_000);

test('TC-E11-STAGE-PHASE-RETARGET (r1 should-3): the stage rows carry the phase number in force — >= 30, then >= 50', async () => {
  const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-E11-STAGE-PHASE-RETARGET.yaml'), 'tc-super-agent')).receipt!;
  const rows = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'acted' && e.row === 'prescribe').map(e => `${t.tick}:${/verify (.+)$/u.exec(e.detail)?.[1]}`));
  expect(rows).toEqual(['1:lands_per_hour >= 30', '2:lands_per_hour >= 50']);
}, 60_000);
