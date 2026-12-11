// SIM-WORLD supervisors · STAGE-INQUIRY-CARD (0.4.12 P1 · OP · INQUIRY-TO-PROPOSAL §5)
// A synthetic inquiry organ run (goal.received inquiry · artifact.produced PDF · human.needed) goes through the real
// organ-event normalizer and the real card entry points: card headline without contact fields, Work shelf PDF first-page
// preview, Approve & send -> approved (policy send_mode), Request changes -> signal.sent steer to the PDF's department,
// the answer lines re-read as the closed card; edges: QC-failed run (no PDF) refuses approve, non-inquiry run -> no card.
import { answerStageInquiryCard, deriveStageInquiryCard, loadStageCardPolicy } from '../../../kit/inquiry/stage-card.js';
import { normalizeOrganEvent, type OrganEvent } from '../../../work-canvas/organ-event.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneStageInquiryCard(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const organ = `inquiry-sim-s${seed}`;
  const now = new Date(Date.parse('2026-12-11T09:00:00Z') + seed * 1000);
  const policy = loadStageCardPolicy();
  const log: OrganEvent[] = [];
  const append = (raw: Record<string, unknown>): void => {
    const r = normalizeOrganEvent(raw, organ, log.length + 1, now);
    if (!('event' in r)) throw new Error(r.error);
    log.push(r.event);
  };
  const company = `Sim Company ${seed}`;
  const task = `R&D 과제 일원화 s${seed}`;
  const run = (withPdf: boolean): OrganEvent[] => {
    log.length = 0;
    append({ type: 'goal.received', inquiry: { company, domain: `sim${seed}.example`, task, interest: 'AX', message: 'proposal please', source: 'web' } });
    append({ type: 'organ.formed', depts: { publish: { label: 'Publish' }, reply: { label: 'Reply' } } });
    if (withPdf) append({ type: 'artifact.produced', dept: 'publish', pages: 10 + seed, artifact: { id: `proposal-s${seed}.pdf`, kind: 'pdf', url: 'proposal/final.pdf', thumb: 'proposal/p1.png' } });
    append({ type: 'human.needed', decisionId: `dec-s${seed}`, dept: 'reply' });
    return [...log];
  };

  const card = deriveStageInquiryCard(run(true), policy);
  if (card.status !== 'awaiting-approval') return fail('card-status', `expected awaiting-approval, got ${JSON.stringify(card)}`);
  if (card.headline !== `New inquiry · ${company} · ${task}`) return fail('card-headline', card.headline);
  if (card.pdf?.id !== `proposal-s${seed}.pdf` || card.pdf.pages !== 10 + seed || card.pdf.previewPage !== policy.previewPage || card.pdf.thumb !== 'proposal/p1.png') {
    return fail('pdf-preview', JSON.stringify(card.pdf));
  }
  if (card.actions.join(',') !== 'approve-send,request-changes') return fail('card-actions', card.actions.join(','));

  const steer = answerStageInquiryCard(card, { action: 'request-changes', who: 'CEO', text: `일정을 ${seed}주 당겨 주세요` }, policy);
  if (!steer.ok || steer.status !== 'changes-requested' || steer.steerTo !== 'publish') return fail('request-changes', JSON.stringify(steer));
  const steerLine = steer.events[1];
  if (steerLine?.type !== 'signal.sent' || steerLine.kind !== 'steer' || steerLine.to !== 'publish' || steerLine.text !== `일정을 ${seed}주 당겨 주세요`) {
    return fail('steer-line', JSON.stringify(steerLine));
  }
  for (const e of steer.events) append(e);
  const reworking = deriveStageInquiryCard(log, policy);
  if (reworking.status !== 'changes-requested' || log.at(-1)?.kind !== 'steer') return fail('steer-reread', JSON.stringify(reworking));

  const approve = answerStageInquiryCard(deriveStageInquiryCard(run(true), policy), { action: 'approve-send', who: 'CEO' }, policy);
  if (!approve.ok || approve.status !== 'approved' || approve.sendMode !== policy.sendMode) return fail('approve-send', JSON.stringify(approve));
  for (const e of approve.events) append(e);
  const closed = deriveStageInquiryCard(log, policy);
  if (closed.status !== 'approved' || closed.actions.length !== 0) return fail('approve-reread', JSON.stringify(closed));

  const noPdf = deriveStageInquiryCard(run(false), policy);
  if (noPdf.status !== 'awaiting-approval' || noPdf.pdf !== null || noPdf.reason !== 'pdf-missing' || noPdf.actions.join(',') !== 'request-changes') {
    return fail('qc-failed-card', JSON.stringify(noPdf));
  }
  const refused = answerStageInquiryCard(noPdf, { action: 'approve-send', who: 'CEO' }, policy);
  if (refused.ok || refused.reason !== 'pdf-missing') return fail('qc-failed-approve', JSON.stringify(refused));

  log.length = 0;
  append({ type: 'goal.received', say: `lecture prep s${seed}` });
  const plain = deriveStageInquiryCard(log, policy);
  if (plain.status !== 'ignored' || plain.reason !== 'not-an-inquiry') return fail('non-inquiry', JSON.stringify(plain));

  if (JSON.stringify([card, closed, noPdf]).includes('@')) return fail('privacy', 'card carried a contact-shaped value');

  ctx.recorder.event('sup:stage-inquiry-card', { seed, engine: ctx.engine, status: closed.status, steerTo: steer.steerTo, sendMode: approve.sendMode, qcFailed: refused.reason });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'STAGE-INQUIRY-CARD',
    title: 'STAGE-INQUIRY-CARD: inquiry organ run -> card · PDF first-page preview · Approve & send (draft) · Request changes -> steer; no-PDF and non-inquiry edges',
    run: sceneStageInquiryCard,
  },
];
