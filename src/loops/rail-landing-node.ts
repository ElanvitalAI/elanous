import { lagKey, railStage } from '../kit/elan-organ/rail-install.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger, fitsScqa } from '../decisions/decision-ledger.js';
import { defaultMsgStorePath, openMsgStore } from '../msg/msg-store.js';
import { raise, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { loadRailPolicy, projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { liveRailInputs, railUnknownDueAt } from './trigger-facts.js';
import { actor, askedRange, decisions, greenRange, inspectLanding, landingFacts, railWhy, receipts, riskSummary, rows, verdict, type Landing } from './rail-landing.js';
import { landingPolicy } from './rail-landing-policy.js';
import { approvalGap, unreadDefaults } from './rail-council.js';
import type { TriggerRunInput } from './trigger-registry.js';

function council(root: string, l: Landing, now: Date, ledger: DecisionLedger, repo: string) {
  const p = landingPolicy(), c = p.council;
  const ref = 'rail-install:' + l.batch;
  const dueAt = new Date(+now + c.deadline_min * 60_000).toISOString();
  // RAIL-CARD-FITS: ten risky files made a 364-character line, the ledger refused the card, and no install could be asked for (12-22 15:07).
  const head = 'Risk classes ' + l.risks.join(', ') + ' · ', note = unreadNote(root, now), files = riskSummary(repo, l);
  const card = ledger.raiseOnce({
    title: 'Install risky operations changes ' + l.shas[0]!.slice(0, 12), category: 'scope',
    raisedBy: { agent: p.owner }, refs: [ref, 'tier:delegated'], dueAt, // the council seats answer; without a tier the card also rings the CEO's phone
    scqa: { s: 'Pending operations range ' + l.pair, c: head + riskSummary(repo, l, text => fitsScqa(head + text + note)) + note,
      q: 'Should the council allow installation?', a: 'Default at deadline is ' + c.default },
    options: [{ key: 'a', label: 'Install', consequence: 'Run the update rail' },
      { key: 'b', label: 'Reject', consequence: 'Hold this operations batch' }],
    recommendation: { option: c.default === 'install' ? 'a' : 'b', why: 'Landing policy deadline default' },
    ...(files ? { pendingQuestion: 'Files to read before an approval: ' + files } : {}),
  }, ref);
  if (card.status === 'open') {
    const store = openMsgStore(defaultMsgStorePath(root));
    try {
      for (const to of c.members) store.appendWithProvenance({ from: p.owner, to, kind: 'request',
        body: `🚨 Council ${card.id} · ${card.title} · ${head}${files}${note} · decide a (install) or b (reject) by ${card.dueAt}, default ${c.default} · eln decisions decide ${card.id} a --auto --agent <seat> --delegation "<why you may answer>" --note "<every file above, once read>"`
          + ` · a note that misses a file is not counted · stop it: eln rail veto ${card.id} --seat <seat> --why "<reason>"` },
        `${ref}:${to}`);
    } finally { store.close(); }
    if (+now < Date.parse(card.dueAt!)) return { card: card.id };
    ledger.decide(card.id, c.default === 'install' ? 'a' : 'b', { kind: 'auto', agent: actor, delegation: ref });
  }
  const answer = ledger.show(card.id);
  const timeout = answer.decidedBy?.kind === 'auto' && answer.decidedBy.agent === actor;
  const gap = answer.choice === 'a' && !timeout ? approvalGap(answer, inspectLanding(repo, ...l.pair.split('..') as [string, string]).riskFiles ?? []) : null; // the asked range, without what landed since
  if (gap) { // closed by an answer that does not count: the deadline default still applies
    const by = answer.decidedBy?.kind === 'auto' ? answer.decidedBy.agent : p.owner;
    const store = openMsgStore(defaultMsgStorePath(root));
    try { store.appendWithProvenance({ from: p.owner, to: c.members.includes(by) ? by : p.handoff, kind: 'request',
      body: `Your approval of ${card.id} is not counted: ${gap}. The default (${c.default}) applies at ${card.dueAt}. To stop it: eln rail veto ${card.id} --seat <seat> --why "<reason>"` }, `${ref}:gap`); }
    finally { store.close(); }
    if (+now < Date.parse(card.dueAt!)) return { card: card.id };
    return { card: card.id, decision: c.default === 'install' ? 'council-timeout-default' : 'reject' };
  }
  return { card: card.id, decision: answer.choice !== 'a' ? 'reject' : timeout ? 'council-timeout-default' : 'council-approve' };
}

/** A question that cannot be written stops every risky install without a trace. The second failure in a row is told to the handoff seat, once per installed base. */
function cardFailed(root: string, row: { at: string; pair?: string }, error: unknown) {
  const why = error instanceof Error ? error.message : String(error), again = !!rows(receipts(root)).at(-1)?.cardError;
  appendFileSync(receipts(root), JSON.stringify({ ...row, urgent: undefined, lag: false, cardError: why }) + '\n');
  if (!again) return;
  const p = landingPolicy(), store = openMsgStore(defaultMsgStorePath(root));
  try { store.appendWithProvenance({ from: p.owner, to: p.handoff, kind: 'request',
    body: `🚨 The install question for ${row.pair} could not be written twice in a row: ${why}. No install with a risky file can start until this is fixed.` },
    'rail-card-failed:' + row.pair?.split('..')[0]); }
  finally { store.close(); }
}

const unreadNote = (root: string, now: Date) => {
  const { unread, asked } = unreadDefaults(root, now);
  return asked ? ` · ${unread} of the last ${asked} questions in 30 days were installed by default with nobody reading` : '';
};

export function runLanding(input: TriggerRunInput, now = new Date(), info?: { commit?: string; installedAt?: string }, io?: IncidentIo) {
  if (input.stage !== 'live') throw new Error('Landing requires a live trigger');
  const { stateRoot: root, seatState } = input.vars;
  mkdirSync(join(root, 'loops'), { recursive: true });
  return withFileLockSync(receipts(root) + '.lock', () => {
    const inputs = liveRailInputs(seatState, info);
    const due = railUnknownDueAt(root, !!inputs.installedSha && !inputs.mainSha, now);
    if (due && +now >= Date.parse(due)) {
      const { owner } = landingPolicy();
      const port = io ?? liveIncidentIo(root, msgStoreMail(owner));
      if (!port) throw new Error('Missing incident policy');
      const raised = raise(port, { key: 'rail-facts-unknown', owner, coordinator: 'OP', severity: 'P1',
        by: owner, actionRequired: true,
        detail: `Cannot read origin/main for installed ${inputs.installedSha}. Check the canonical repository and fetch origin/main.` }, now);
      if (raised.outcome === 'refused') throw new Error(raised.error);
      appendFileSync(receipts(root), JSON.stringify({ window: input.window, at: now.toISOString(), factsUnknown: true }) + '\n');
      return { outcome: 'ok', factsUnknown: true };
    }
    const l = inputs.landing;
    const repo = join(seatState, '../repo.git');
    const asked = l && askedRange(root, l);
    const q = l && asked === l && l.risks.length ? greenRange(root, repo, l) : asked;
    if (!l && !inputs.mainSha?.startsWith(inputs.installedSha || '?')) throw new Error('Cannot recheck landing');
    const f = l && landingFacts(l, now, root, inputs.lastRailAt);
    const urgent = f?.['rail.urgent'] as string | undefined;
    const recovery = f?.['rail.recovery'];
    const node = f?.['rail.blocker'];
    const row = { urgent, recovery, node, reason: urgent ? 'leverage' : undefined,
      window: input.window, at: now.toISOString(), pair: (q ?? l)?.pair, batch: (q ?? l)?.batch, lag: !!f?.['rail.lagDue'] };
    let result: { decision?: string; card?: string } = {};
    if (l && f) {
      if (urgent && recovery) {
        const p = landingPolicy(), rail = loadRailPolicy().policy;
        const port = io ?? liveIncidentIo(root, msgStoreMail(p.owner));
        if (!port || !rail) throw new Error('Missing rail incident policy');
        const owner = recovery === 'retry' ? rail.owner : p.handoff;
        const raised = raise(port, { key: `rail-install-${recovery}-${urgent}`, owner, coordinator: p.handoff,
          severity: 'P1', by: p.owner, actionRequired: true,
          detail: `HQ install overdue for ${urgent} · blocking node ${node} · ${recovery}` }, now);
        if (raised.outcome === 'refused') throw new Error(raised.error);
        Object.assign(row, { owner });
      } else if (row.lag && !urgent) {
        const last = projectRail(readRailRows(root)).lastByKind.rail;
        const { owner } = railStage();
        const port = io ?? liveIncidentIo(root, msgStoreMail(owner));
        if (!port) throw new Error('Missing incident policy');
        const raised = raise(port, { key: lagKey, owner,
          severity: 'P1', by: owner, actionRequired: true,
          detail: `Operations install lag ${f['rail.opsLagMin']} min · ${l.pair} · last rail ${last?.outcome ?? 'unknown'} rc ${last?.rc ?? 'unknown'}` }, now);
        if (raised.outcome === 'refused') throw new Error(raised.error);
      }
      const prior = q ? verdict(root, q) : undefined;
      if (f['rail.docsOnly']) result = { decision: 'skipped-docs-only' };
      if (q && f['rail.installPending'] && +now >= Date.parse(String(f['rail.opsDueAt']))) {
        try {
          result = prior ? { decision: prior } : q.risks.length ? council(root, q, now, new DecisionLedger({ stateDir: root, now: () => now,
            releaseRoot: join(root, 'release'), repoRoot: repo }), repo) : { decision: 'auto' };
        } catch (error) { cardFailed(root, row, error); throw error; }
      }
      // Make the authorization durable before the event becomes visible to another tick.
      if (result.decision && !prior) appendFileSync(decisions(root), JSON.stringify({ ...row, ...result }) + '\n');
      if (recovery === 'retry' || (result.decision && f['rail.installPending'] && result.decision !== 'reject')) {
        const path = triggerEventLedgerPath(root), id = urgent ? 'rail-' + urgent + (recovery ? '-retry' : '') : 'rail-' + (q ?? l).batch;
        if (!existsSync(path) || !readFileSync(path, 'utf8').includes(JSON.stringify(id))) {
          const why = urgent ? railWhy(urgent, !!recovery) : 'ops landing ' + (q ?? l).shas.slice(0, 40).map(s => s.slice(0, 12)).join(' ');
          appendTriggerEvent(path, 'rail.now', { actor, why, ...(urgent ? { recovery_key: why } : {}) }, now, id);
        }
      }
    }
    const authorized = urgent && !!result.decision && result.decision !== 'reject';
    appendFileSync(receipts(root), JSON.stringify({ ...row, card: result.card, authorized, delivered: !!result.decision }) + '\n');
    return { outcome: 'ok', ...result };
  });
}
