import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { answerStageInquiryCard, deriveStageInquiryCard } from '../../../kit/inquiry/stage-card.js';
import { normalizeOrganEvent, type OrganEvent } from '../../../work-canvas/organ-event.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/supervisors/stage-inquiry-card.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/supervisors/stage-inquiry-card.json');

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const at = new Date('2026-12-11T09:00:00Z');
const line = (seq: number, raw: Record<string, unknown>): OrganEvent => {
  const r = normalizeOrganEvent(raw, 'inquiry-acme', seq, at);
  if (!('event' in r)) throw new Error(r.error);
  return r.event;
};
const inquiryRun = (withPdf: boolean): OrganEvent[] => [
  line(1, { type: 'goal.received', inquiry: { company: 'Acme Labs', domain: 'acme.example', task: 'R&D 과제 일원화', interest: 'AX', message: 'hello', source: 'web' } }),
  line(2, { type: 'organ.formed', depts: { publish: { label: 'Publish' } } }),
  ...(withPdf ? [line(3, { type: 'artifact.produced', dept: 'publish', pages: 12, artifact: { id: 'proposal.pdf', kind: 'pdf', title: 'Proposal', url: 'proposal/final.pdf', thumb: 'proposal/p1.png' } })] : []),
  line(4, { type: 'human.needed', decisionId: 'dec-1', dept: 'publish' }),
];

describe('STAGE-INQUIRY-CARD entry point', () => {
  test('inquiry run -> card with PDF first-page preview and both actions', () => {
    const card = deriveStageInquiryCard(inquiryRun(true));
    expect(card.status).toBe('awaiting-approval');
    if (card.status === 'ignored') throw new Error('expected a card');
    expect(card.headline).toBe('New inquiry · Acme Labs · R&D 과제 일원화');
    expect(card.pdf).toEqual({ id: 'proposal.pdf', url: 'proposal/final.pdf', thumb: 'proposal/p1.png', pages: 12, previewPage: 1 });
    expect(card.actions).toEqual(['approve-send', 'request-changes']);
    expect(JSON.stringify(card)).not.toContain('hello@');
  });

  test('Request changes -> steer to the owning department; Approve & send -> approved draft', () => {
    const card = deriveStageInquiryCard(inquiryRun(true));
    const steer = answerStageInquiryCard(card, { action: 'request-changes', text: '일정을 2주 당겨 주세요', who: 'CEO' });
    expect(steer).toMatchObject({ ok: true, status: 'changes-requested', nextAction: 'rework' });
    if (!steer.ok) throw new Error('expected ok');
    expect(steer.events[1]).toEqual({ type: 'signal.sent', from: 'person', who: 'CEO', to: 'publish', kind: 'steer', text: '일정을 2주 당겨 주세요' });
    const approve = answerStageInquiryCard(card, { action: 'approve-send', who: 'CEO' });
    expect(approve).toMatchObject({ ok: true, status: 'approved', sendMode: 'draft', nextAction: 'create-reply-draft' });
  });

  test('edges: no PDF refuses approve · empty steer refused · non-inquiry run yields no card', () => {
    const noPdf = deriveStageInquiryCard(inquiryRun(false));
    expect(noPdf.status === 'ignored' ? null : [noPdf.pdf, noPdf.reason, noPdf.actions]).toEqual([null, 'pdf-missing', ['request-changes']]);
    expect(answerStageInquiryCard(noPdf, { action: 'approve-send', who: 'CEO' })).toEqual({ ok: false, reason: 'pdf-missing', next: 'request-changes' });
    expect(answerStageInquiryCard(deriveStageInquiryCard(inquiryRun(true)), { action: 'request-changes', text: '  ', who: 'CEO' })).toEqual({ ok: false, reason: 'steer-text-empty', next: 'write-the-change' });
    expect(deriveStageInquiryCard([line(1, { type: 'goal.received', say: 'lecture prep' })])).toEqual({ status: 'ignored', reason: 'not-an-inquiry' });
  });
});

describe('STAGE-INQUIRY-CARD sim-world conformance', () => {
  for (const seed of [1, 2, 3]) { // Source: goal CONTRACT proof_budget.seeds = 3
    test(`seed ${seed} passes on legacy and graph engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), `sim-stage-inquiry-card-s${seed}-`));
      temps.push(runDir);
      const out = await runSimWorldPackInProcess({
        world: 'supervisors',
        packRoot: PACK_ROOT,
        only: 'STAGE-INQUIRY-CARD',
        seed,
        engine: 'both',
        expectFile: SHARD_EXPECT,
        expectBaseFile: null,
        runDir,
      });
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    });
  }

  test('STAGE-INQUIRY-CARD is registered green in standalone pack & expect shard', () => {
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('STAGE-INQUIRY-CARD');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['supervisors/STAGE-INQUIRY-CARD']?.expect).toBe('green');
  });
});
