// TC-ELAN-ACTS-ON-MAIL — the coordinator super Elans (TC · UX · MK) on the elan-sim tick door with inbound scene mail: each
// registered scene passes (requests → a fleet goal or a COS card · receipts and own mail never re-intaken · the wake bulletin seen ·
// a peer answering every receipt gets two, then silence). Expectations are literals.
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { registeredScenes, runElanSimFile } from './run.js';
import { parseElanSimScene } from './scene.js';

const REPO = resolve(import.meta.dir, '../../..');

test('registered organ scenes: one per coordinator super Elan', () => {
  expect(['tc-super-agent', 'ux-super-agent', 'mk-super-agent'].map(a => registeredScenes(a).map(f => f.split('/').pop()))).toEqual([
    ['TC-MAIL-TO-GOAL.yaml'], ['UX-MAIL-RECEIPT-NO-LOOP.yaml'], ['MK-MAIL-TO-GOAL.yaml']]);
});

for (const [agent, file] of [['tc-super-agent', 'TC-MAIL-TO-GOAL'], ['ux-super-agent', 'UX-MAIL-RECEIPT-NO-LOOP'], ['mk-super-agent', 'MK-MAIL-TO-GOAL']] as const) {
  test(`${file}: passes on the elan-organ.observe binder`, async () => {
    const r = await runElanSimFile(join(REPO, `src/ux-sim/elan-sim/scenes/${agent}/${file}.yaml`), agent);
    const x = r.receipt!;
    expect([x.kind, x.verdict, x.expect.filter(e => !e.pass).map(e => e.why)]).toEqual(['elan-organ.observe', 'pass', []]);
  }, 60_000);
}

test('TC-MAIL-TO-GOAL: the receipts went to BRD once and GATE-DESK twice · DIRECTOR named nowhere', async () => {
  const x = (await runElanSimFile(join(REPO, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml'), 'tc-super-agent')).receipt!;
  const mails = x.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => `${t.tick}:${e.to}`));
  expect(mails).toEqual(['1:BRD', '2:GATE-DESK', '3:GATE-DESK']);
  expect(JSON.stringify(x).includes('DIRECTOR')).toBe(false);
}, 60_000);

test('scene mail: a malformed mail entry is a parse error, never a guess', () => {
  const bad = parseElanSimScene('schema: elan-sim-scene@1\nid: X-BAD\nagent: tc-super-agent\nstart: "2026-12-12T00:00:00Z"\nticks: [{ mail: [{ id: 0, from: tc, body: 1 }] }]\nexpect: []\n');
  expect(bad.errors.some(e => e.includes('.mail must be a list of'))).toBe(true);
});
