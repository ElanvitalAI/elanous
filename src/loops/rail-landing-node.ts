import { lagKey, railStage } from '../kit/elan-organ/rail-install.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger, fitsScqa, type DecisionEntry } from '../decisions/decision-ledger.js';
import { defaultMsgStorePath, openMsgStore } from '../msg/msg-store.js';
import { raise, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { loadRailPolicy, projectRail, readRailRows } from '../kit/stage-ledger/rail.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { liveRailInputs, railUnknownDueAt } from './trigger-facts.js';
import { actor, askedNow, askedRange, decisions, greenRange, inspectLanding, landingFacts, newHeld, railWhy, receipts, rejectedInstall, riskSummary, rows, safePrefix, verdict, type Landing } from './rail-landing.js';
import type { Held } from './rail-held.js';
import { landingPolicy } from './rail-landing-policy.js';
import { approvalGap, unreadDefaults, withCouncilLock } from './rail-council.js';
import { canaryReason, installedCanary } from '../worker/fleet-canary-ledger.js';
import { runGitCommand } from '../git-fs/runner.js';
import type { TriggerRunInput } from './trigger-registry.js';

function council(root: string, l: Landing, now: Date, ledger: DecisionLedger, repo: string, retry?: string) {
  const p = landingPolicy(), c = p.council;
  // RAIL-WAITS-FOR-GREEN-CANARY: silence approves only on top of a build whose canary is green. Otherwise the question stays open for a seat.
  const base = l.pair.split('..')[0]!, canary = installedCanary(root, base, +now), unproven = ['running', 'not-green'].includes(canary);
  const ref = 'rail-install:' + l.batch;
  const inspected = inspectLanding(repo, ...l.pair.split('..') as [string, string]);
  const security = inspected.risks.includes('security4');
  const history = security ? ledger.list({ status: 'all' }).filter(entry => entry.refs?.includes(ref)) : [];
  const previous = history.find(entry => entry.status === 'open') ?? history.sort((a, b) => b.id.localeCompare(a.id))[0];
  const invalid = previous?.status !== 'open' && previous?.choice === 'a' &&
    (previous.decidedBy?.kind === 'auto' && previous.decidedBy.agent === actor || !!approvalGap(previous, inspectLanding(repo, ...l.pair.split('..') as [string, string]).riskFiles ?? []));
  const expired = previous?.status === 'withdrawn' && previous.withdrawReason === 'Security approval expired without an answer.';
  const cardRef = retry ? `${ref}:retry:${retry}` : invalid || expired ? `${ref}:retry:${previous!.id}` : previous?.refs?.find(r => r.startsWith(`${ref}:retry:`)) ?? ref;
  const dueAt = new Date(+now + c.deadline_min * 60_000).toISOString();
  // RAIL-CARD-FITS: ten risky files made a 364-character line, the ledger refused the card, and no install could be asked for (12-22 15:07).
  const head = 'Risk classes ' + l.risks.join(', ') + ' · ', note = unreadNote(root, now), files = riskSummary(repo, l);
  let review = '';
  if (security) {
    const paths = inspectLanding(repo, ...l.pair.split('..') as [string, string]).riskFiles ?? [];
    if (!paths.length) throw new Error('Security review paths are unknown');
    const diff = runGitCommand(repo, ['diff', '--numstat', '--no-renames', l.pair, '--', ...paths], { timeout: 5000, maxBuffer: 8 << 20 });
    if (diff.status !== 0 || diff.errorCode) throw new Error('Security changed-line summary unavailable');
    review = `Files to review: ${paths.join(', ')}\nChanged lines (added, deleted, path):\n${diff.stdout.trim() || 'No net changed lines (changes were reverted).'}`;
  }
  const card = ledger.raiseOnce({
    title: (canary === 'running' ? 'Canary still running · install ' : unproven ? 'No green canary · install ' : 'Install risky operations changes ') + l.shas[0]!.slice(0, 12), category: 'scope',
    raisedBy: { agent: p.owner }, refs: [...new Set([ref, cardRef, 'tier:delegated', ...(inspected.securityChanges ?? []).map(change => `commit:${change.sha}`)])], dueAt, // the council seats answer; without a tier the card also rings the CEO's phone
    scqa: { s: 'Pending operations range ' + l.pair, c: head + riskSummary(repo, l, text => fitsScqa(head + text + note)) + note,
      q: 'Should the council allow installation?', a: unproven ? `The mandatory canary of ${base.slice(0, 12)} is not green, so there is no default. A seat must answer.` : security ? 'Wait for an answer; ask again at each deadline' : 'Default at deadline is ' + c.default },
    options: [{ key: 'a', label: 'Install', consequence: 'Run the update rail' },
      { key: 'b', label: 'Reject', consequence: 'Hold this operations batch' }],
    recommendation: { option: c.default === 'install' && !unproven && !security ? 'a' : 'b', why: unproven ? 'Read why the canary is not green first' : security ? 'Security files require an answer' : 'Landing policy deadline default' },
    ...(review ? { pendingQuestion: review } : files ? { pendingQuestion: 'Files to read before an approval: ' + files } : {}),
    ...(security ? { answerCheck: { kind: 'council-approval' as const, option: 'a', files: inspectLanding(repo, ...l.pair.split('..') as [string, string]).riskFiles ?? [] } } : {}),
  }, cardRef);
  // A later change to an already-asked security file supersedes the old question,
  // including a revert: its replacement has its own deadline and reminder key.
  const prefix = base + '..';
  const old = rows(receipts(root)).filter(r => r.card && r.batch?.startsWith(prefix)).at(-1);
  if (security && old?.card && old.card !== card.id && old.batch !== l.batch) {
    const boundary = l.shas.indexOf(old.batch.slice(prefix.length));
    const older = new Set((l.securityChanges ?? []).filter(c => l.shas.indexOf(c.sha) >= boundary).flatMap(c => c.files));
    const changed = boundary >= 0 && (l.securityChanges ?? []).some(c => l.shas.indexOf(c.sha) < boundary && c.files.some(f => older.has(f)));
    if (changed && ledger.show(old.card).status === 'open') ledger.withdraw(old.card, 'Superseded by a new security install question.');
  }
  if (card.status === 'open') {
    const store = openMsgStore(defaultMsgStorePath(root));
    try {
      for (const to of c.members) store.appendWithProvenance({ from: p.owner, to, kind: 'request',
        body: `🚨 Council ${card.id} · ${card.title} · ${head}${files}${note} · decide a (install) or b (reject) by ${card.dueAt}, ${unproven ? 'no default (no green canary), an answer is required' : security ? 'an answer is required' : `default ${c.default}`} · eln decisions decide ${card.id} a --auto --agent <seat> --delegation "<why you may answer>" --note "<every file above, once read>"`
          + ` · a note that misses a file is not counted · stop it: eln rail veto ${card.id} --seat <seat> --why "<reason>"` },
        `${cardRef}:${to}`);
      if (security) {
        // The chain spans installed bases and revisions; an answered card resets it.
        // Anchor the notification to its first expired card so retries cannot duplicate it.
        const chain = ledger.list({ status: 'all' }).filter(entry => entry.answerCheck?.kind === 'council-approval'
          && entry.refs?.some(r => r.startsWith('rail-install:')))
          .sort((a, b) => a.id.localeCompare(b.id));
        let streak: DecisionEntry[] = [];
        for (const entry of chain) {
          if (entry.status === 'withdrawn' && entry.withdrawReason === 'Security approval expired without an answer.') streak.push(entry);
          else if (entry.status === 'decided') streak = [];
        }
        if (streak.length >= 2) for (const to of c.security_unanswered_notify) store.appendWithProvenance({ from: p.owner, to, kind: 'request',
          body: `🚨 Two security install questions expired unanswered. ${card.id} needs review; no installation is approved. ${review}` },
          `rail-security-unanswered:${streak[0]!.id}:${to}`);
      }
    } finally { store.close(); }
    if (+now < Date.parse(card.dueAt!)) return { card: card.id };
    if (security) {
      ledger.withdraw(card.id, 'Security approval expired without an answer.');
      return council(root, l, now, ledger, repo, card.id);
    }
    if (unproven) return unanswered(root, l, card, ref, now, ledger, security);
    ledger.decide(card.id, c.default === 'install' ? 'a' : 'b', { kind: 'auto', agent: actor, delegation: ref });
  }
  const answer = ledger.show(card.id);
  const timeout = answer.decidedBy?.kind === 'auto' && answer.decidedBy.agent === actor;
  const gap = answer.choice === 'a' && !timeout ? approvalGap(answer, inspectLanding(repo, ...l.pair.split('..') as [string, string]).riskFiles ?? []) : null; // the asked range, without what landed since
  if (gap) { // closed by an answer that does not count: the deadline default still applies
    const by = answer.decidedBy?.kind === 'auto' ? answer.decidedBy.agent : p.owner;
    const store = openMsgStore(defaultMsgStorePath(root));
    try { store.appendWithProvenance({ from: p.owner, to: by, kind: 'request',
      body: `Your approval of ${card.id} is not counted: ${gap}. The default (${c.default}) applies at ${card.dueAt}. To stop it: eln rail veto ${card.id} --seat <seat> --why "<reason>"` }, `${ref}:gap`); }
    finally { store.close(); }
    if (+now < Date.parse(card.dueAt!)) return { card: card.id };
    if (unproven) return unanswered(root, l, card, ref, now, ledger, security);
    return { card: card.id, decision: c.default === 'install' ? 'council-timeout-default' : 'reject' };
  }
  return { card: card.id, decision: answer.choice !== 'a' ? 'reject' : timeout ? 'council-timeout-default' : 'council-approve' };
}

/** The deadline passed on a build without a green canary. Silence installs nothing at first and the handoff seat is told. After
 *  `release_after_min` more the release seat decides, or hands over the cause and what to do: the question is never left waiting. */
function unanswered(root: string, l: Landing, card: DecisionEntry, ref: string, now: Date, ledger: DecisionLedger, security: boolean): { card: string; decision?: string } {
  const p = landingPolicy(root), base = l.pair.split('..')[0]!, by = p.council.release_seat;
  const tell = (body: string, key: string) => {
    const store = openMsgStore(defaultMsgStorePath(root));
    try { store.appendWithProvenance({ from: p.owner, to: p.handoff, kind: 'request', body }, ref + key); } finally { store.close(); }
    return { card: card.id };
  };
  if (security || +now < Date.parse(card.dueAt!) + p.council.release_after_min * 60_000 || installedCanary(root, base, +now) !== 'not-green')
    return tell(`🚨 ${card.id} waits for you: the installed build ${base.slice(0, 12)} has no green canary, so its deadline installs nothing. Decide a (install) or b (reject).${security ? '' : ` After ${p.council.release_after_min} more minutes ${by} decides.`}`, ':canary');
  const { why, cause } = canaryReason(root, base);
  if (cause !== 'environment') return tell(`🚨 ${card.id}: ${by} holds the next build. The canary of ${base.slice(0, 12)} ${cause === 'regression' ? 'found a defect' : 'ended for a reason that is not known to be the servers\''} (${why}). Next: ${cause === 'regression' ? 'land its repair' : 'find out why'}, or read the range and answer a if the repair is in it: ${l.pair}`, ':release');
  const note = `Nobody answered. The canary of ${base.slice(0, 12)} did not measure the build (${why}), so the next build goes on and has its own canary.`;
  // A card closed by an answer that does not count cannot carry this one: the decision gets a card of its own, so that it is always on record.
  const own = card.status === 'open' ? card : ledger.raiseOnce({ title: 'No green canary · ' + by + ' decides ' + l.shas[0]!.slice(0, 12), category: 'scope',
    raisedBy: { agent: by }, refs: [ref + ':release', 'tier:delegated'], dueAt: now.toISOString(),
    scqa: { s: 'Pending operations range ' + l.pair, c: `The answer to ${card.id} did not count`, q: 'Should the next build install?', a: 'The canary did not measure the build' },
    options: [{ key: 'a', label: 'Install', consequence: 'Run the update rail' }, { key: 'b', label: 'Reject', consequence: 'Hold this operations batch' }],
    recommendation: { option: 'a', why: 'The canary did not measure the build' } }, ref + ':release');
  if (own.status === 'open') ledger.decide(own.id, 'a', { kind: 'auto', agent: by, delegation: ref }, note);
  else if (own.choice !== 'a' || own.decidedBy?.kind !== 'auto' || own.decidedBy.agent !== by || !own.note) return { card: own.id }; // closed by somebody else
  tell(`${own.id}: ${by} installs. ${note}`, ':release');
  return { card: own.id, decision: 'release-decided' };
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

/** One line to the handoff seat when the wait begins (without 🚨 its inbox parks machine mail for a digest). The key makes a second one impossible. */
function tellHeld(root: string, held: Held, l: Landing) {
  const p = landingPolicy(root), store = openMsgStore(defaultMsgStorePath(root));
  try { store.appendWithProvenance({ from: p.owner, to: held.to ?? p.handoff, kind: 'request',
    body: `🚨 The next install waits: ${held.text}. ${l.shas.length} landed changes are not on HQ, and a GREEN build is ready.` }, 'rail-held:' + held.key); }
  finally { store.close(); }
}

const unreadNote = (root: string, now: Date) => {
  const { unread, asked } = unreadDefaults(root, now);
  return ` · ${unread} of the last ${asked} questions in 30 days were installed by default with nobody reading`;
};

export function runLanding(input: TriggerRunInput, now = new Date(), info?: { commit?: string; installedAt?: string }, io?: IncidentIo) {
  if (input.stage !== 'live') throw new Error('Landing requires a live trigger');
  const { stateRoot: root, seatState } = input.vars;
  mkdirSync(join(root, 'loops'), { recursive: true });
  return withFileLockSync(receipts(root) + '.lock', () => {
    const inputs = liveRailInputs(seatState, info, root, now);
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
    // OLDER-ASK-DOES-NOT-REPLACE: the ask that lost to an open one for a newer commit is closed with its reason, so it does not try again later.
    const replaced: { id: string; sha: string; by: string }[] = [];
    if (l) askedNow(root, l.pair.split('..')[0]!, +now, inputs.lastRailAt, replaced);
    // An ask that waited while another run installed its commit on every server is answered. After a hold (`no_start`) it went first and cost the approved install a round (12-26 10:07).
    const last = projectRail(readRailRows(root)).lastByKind.rail, base = l?.pair.split('..')[0];
    const answered = !!base && last?.target === base && last.outcome === 'ok' && !last.failedHosts?.length && !last.namedHosts;
    if (replaced.length || answered) {
      const { openTriggerRegistry } = require('./trigger-registry.js') as typeof import('./trigger-registry.js');
      const { closeNamedRetries } = require('./trigger-retry-aside.js') as typeof import('./trigger-retry-aside.js');
      const db = openTriggerRegistry(root);
      try {
        if (answered) closeNamedRetries(db, 'rail', base!, `${base} is installed on every server`, now);
        for (const r of replaced) closeNamedRetries(db, 'rail', r.sha, `an open ask for the newer commit ${r.by} contains ${r.sha}; ask again with replace=yes to install the older one`, now);
      } finally { db.close(); }
    }
    // Expire the prior question before selecting its range: a replacement must ask about
    // the latest green revision, not keep the older range pinned by askedRange.
    const priorCard = l && rows(receipts(root)).filter(r => r.card && r.batch?.startsWith(l.pair.split('..')[0] + '..')).at(-1)?.card;
    let expiredSecurity = false;
    if (priorCard) {
      const ledger = new DecisionLedger({ stateDir: root, now: () => now });
      const entry = ledger.show(priorCard);
      if (entry.answerCheck?.kind === 'council-approval' && entry.status === 'open' && entry.dueAt && +now >= Date.parse(entry.dueAt)) {
        ledger.withdraw(entry.id, 'Security approval expired without an answer.');
        expiredSecurity = true;
      } else expiredSecurity = entry.status === 'withdrawn' && entry.withdrawReason === 'Security approval expired without an answer.';
    }
    const asked = l && (expiredSecurity ? l : askedRange(root, l, undefined, +now));
    if (asked && asked !== l) Object.assign(asked, (({ risks, riskFiles }) => ({ risks, riskFiles }))(inspectLanding(repo, ...asked.pair.split('..') as [string, string])));
    // A failed or unmeasured canary of the installed build is a risk of its own: the council is asked, nothing installs by itself.
    const unproven = !!l && installedCanary(root, l.pair.split('..')[0]!, +now) === 'not-green';
    // Approved or asked, a range ends at a GREEN commit: an unmeasured tip gets no approval that could wait on the shelf.
    const range = l && asked === l ? greenRange(root, repo, l, +now) : asked;
    const q = range && unproven ? { ...range, risks: [...range.risks, 'canary-not-green'] } : range;
    if (!l && !inputs.mainSha?.startsWith(inputs.installedSha || '?')) throw new Error('Cannot recheck landing');
    const f = l && landingFacts(l, now, root, inputs.lastRailAt, repo);
    const urgent = f?.['rail.urgent'] as string | undefined;
    const recovery = f?.['rail.recovery'];
    const node = f?.['rail.blocker'];
    const held = l && newHeld(root, l, +now, undefined, inputs.lastRailAt);
    if (held) tellHeld(root, held, inputs.landing!);
    const row = { ...(held ? { held: held.key } : {}), urgent, recovery, node, reason: urgent ? 'leverage' : undefined, dueWhy: f?.['rail.dueWhy'],
      window: input.window, at: now.toISOString(), pair: (q ?? l)?.pair, batch: (q ?? l)?.batch, lag: !!f?.['rail.lagDue'],
      ...(f?.['rail.approvalRetry'] ? { reason: 'approval-retry' } : {}) };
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
      withCouncilLock(root, () => {
        const rejection = q && rejectedInstall(root, q, +now, inputs.lastRailAt);
        const held = rejection?.held;
        const prior = q ? verdict(root, q) : undefined;
        const retry = rejection && !held && prior === 'reject' ? rejection.card + ':' + rejection.until : undefined;
        if (f['rail.docsOnly']) result = { decision: 'skipped-docs-only' };
        if (q && !held && f['rail.installPending'] && +now >= Date.parse(String(f['rail.opsDueAt']))) {
          try {
            result = prior && !retry ? { decision: prior } : q.risks.length ? council(root, q, now, new DecisionLedger({ stateDir: root, now: () => now,
              releaseRoot: join(root, 'release'), repoRoot: repo }), repo, retry) : { decision: 'auto' };
          } catch (error) { cardFailed(root, row, error); throw error; }
        }
        // A security question holds only the risky suffix, not an earlier green, risk-free prefix.
        if (q && result.card && !result.decision && q.risks.includes('security4')) {
          const safe = safePrefix(root, repo, q, +now);
          const safeVerdict = safe && verdict(root, safe);
          // Give an urgent change beyond the prefix its first answer window, then release the safe prefix on expiry.
          if (safe && (!urgent || safe.shas.includes(urgent) || expiredSecurity) && safeVerdict !== 'reject' && safeVerdict !== 'skipped-docs-only') {
            if (!safeVerdict) appendFileSync(decisions(root), JSON.stringify({ ...row, pair: safe.pair, batch: safe.batch, decision: 'auto', reason: 'security-safe-prefix', card: result.card }) + '\n');
            const path = triggerEventLedgerPath(root), id = 'rail-' + safe.batch;
            if (!existsSync(path) || !readFileSync(path, 'utf8').includes(JSON.stringify(id)))
              appendTriggerEvent(path, 'rail.now', { actor, why: 'ops landing ' + safe.shas.slice(0, 40).map(s => s.slice(0, 12)).join(' ') }, now, id);
          }
        }
        // Make the authorization durable before the event becomes visible to another tick.
        if (result.decision && (!prior || retry)) {
          const pin = q?.pair.split('..')[1], history = rows(decisions(root));
          if (q && result.decision !== 'reject' && askedNow(root, l.pair.split('..')[0]!, +now, inputs.lastRailAt)?.sha === pin) {
            for (const r of history.filter(r => r.pair?.startsWith(l.pair.split('..')[0] + '..') && r.decision
              && history.filter(x => x.batch === r.batch && x.decision).at(-1) === r
              && ['auto', 'council-approve', 'council-timeout-default', 'release-decided'].includes(r.decision))) {
              const sha = r.pair.split('..')[1]!;
              if (l.shas.indexOf(pin!) >= 0 && l.shas.indexOf(sha) > l.shas.indexOf(pin!))
                appendFileSync(decisions(root), JSON.stringify({ at: now.toISOString(), pair: r.pair, batch: r.batch, decision: 'superseded', reason: `newer approved commit ${pin}` }) + '\n');
            }
          }
          appendFileSync(decisions(root), JSON.stringify({ ...row, ...result }) + '\n');
        }
        if (!held && (recovery === 'retry' || (result.decision && f['rail.installPending'] && result.decision !== 'reject'))) {
          // SAME-LEVERAGE-NEXT-INSTALL (12-25 00:36): an install that ended before the urgent commit leaves the same urgent commit for the next one.
          // An id of that commit alone took the approved next install for the one already asked for, so it names the installed build too.
          const base = l.pair.split('..')[0]!.slice(0, 12);
          const path = triggerEventLedgerPath(root), id = (urgent ? 'rail-' + urgent + '-from-' + base + (recovery ? '-retry' : '') : 'rail-' + (q ?? l).batch)
            + (f['rail.approvalRetry'] ? '-approval-retry' : '');
          if (!existsSync(path) || !readFileSync(path, 'utf8').includes(JSON.stringify(id))) {
            const why = urgent ? railWhy(urgent, !!recovery) : 'ops landing ' + (q ?? l).shas.slice(0, 40).map(s => s.slice(0, 12)).join(' ');
            const delivery = rows(receipts(root)).find(r => r.batch === (q ?? l).batch && r.delivered);
            const named = askedNow(root, l.pair.split('..')[0]!, +now, inputs.lastRailAt)?.sha;
            appendTriggerEvent(path, 'rail.now', { actor, why, ...(named && !recovery ? { approved_sha: (q ?? l).pair.split('..')[1], approved_at: delivery?.at ?? now.toISOString() } : {}), ...(urgent ? { recovery_key: why } : {}) }, now, id);
          }
        }
      });
    }
    const authorized = urgent && !!result.decision && result.decision !== 'reject';
    appendFileSync(receipts(root), JSON.stringify({ ...row, card: result.card, authorized, delivered: !!result.decision }) + '\n');
    return { outcome: 'ok', ...result };
  });
}
