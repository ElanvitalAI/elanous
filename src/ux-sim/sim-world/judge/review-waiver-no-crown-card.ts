// REVIEW-WAIVER-NO-CROWN-CARD — evaluates delegation before raising cards:
//   1) non-security review FAIL → auto-waived · decisions raise 0 · 0 대표 cards
//   2a) pregate RED → 0 cards · 1 re-pregate/repair queue row
//   2b) missing receipt → 0 cards · 1 re-pregate/repair queue row
//   3) real defect in the 4 security categories → 1 대표 card
//   4a) unreadable delegation file → 0 cards · fail-closed waiting state
//   4b) missing granted_at (at) in delegation file → 0 cards · fail-closed waiting state
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import {
  appendCardStatus, DecisionCardService, type CardRef, type CardTransport, type CardView, type DecisionCardUi,
} from '../../../decisions/decision-cards.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import {
  readAudit, reviewWaiverLine, runReviewWaiver, tryLoadReviewWaiverPolicy,
  type PregateFact, type ReviewFact, type ReviewWaiverPorts,
} from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { HOLD_TEXT, policyText } from './review-waiver-collect-prefilter.js';

const H = (c: string) => c.repeat(40);
const H1 = H('1');
const OWNER = '777000';
const FAIL_AT = '2026-12-06T00:14:00Z';
const RATIONALE_AT = '2026-12-06T00:45:00Z';
const NOW = new Date('2026-12-06T01:20:00Z');
const UI: DecisionCardUi = { snoozeMin: 60, reminderEveryMin: 120, reminderMax: 2, batchMin: 2, nonceHex: 8 };

class FakeTransport implements CardTransport {
  readonly platform = 'telegram' as const;
  readonly sent: Array<{ chat: string; view: CardView }> = [];
  async ownerChats() { return [OWNER]; }
  async send(chat: string, view: CardView): Promise<CardRef | null> { this.sent.push({ chat, view }); return { chat, message: String(9000 + this.sent.length) }; }
  async edit() {}
  async notify() {}
}

function countNonSecurityWaiverCardsInJsonl(ledgerPath: string): number {
  if (!existsSync(ledgerPath)) return 0;
  let count = 0;
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as { type?: string; entry?: { category?: string; refs?: string[] } };
    if (row.type !== 'raised' || !row.entry) continue;
    const refs = row.entry.refs ?? [];
    if (refs.includes('kind:review-waiver') && row.entry.category === 'other' && !refs.includes('class:security')) count++;
  }
  return count;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-WAIVER-NO-CROWN-CARD',
    title: 'Review waiver evaluates delegation first: non-security auto-waived (0 cards), RED/missing receipt to repair queue (0 cards), security-4 to 1 crown card, unreadable/missing-at delegation fail-closed waiting (0 cards)',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'review-waiver-no-crown-card');
      const delegationYaml = policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString());
      const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: delegationYaml });
      const reviewer = resourceFacts().review.primary;

      const makeWorld = (sub: string, opts: {
        prNum: number;
        pregate: (p: PrInfo) => PregateFact | null;
        review: ReviewFact;
      }) => {
        const stateRoot = join(root, sub);
        const decDir = join(stateRoot, 'decisions');
        mkdirSync(stateRoot, { recursive: true });
        const policyPath = join(stateRoot, 'delegation.yaml');
        writeFileSync(policyPath, delegationYaml);

        const ledger = new DecisionLedger({
          stateDir: decDir,
          now: () => NOW,
          resolveVersion: () => ({ released: '0.4.6', dev: '0.4.7-dev.0' }) as never,
        });
        let raises = 0;
        const origRaise = ledger.raise.bind(ledger);
        const origRaiseOnce = ledger.raiseOnce.bind(ledger);
        ledger.raise = ((input) => { raises++; return origRaise(input); }) as typeof ledger.raise;
        ledger.raiseOnce = ((input, ref) => {
          const before = ledger.list({ status: 'all' }).length;
          const entry = origRaiseOnce(input, ref);
          if (ledger.list({ status: 'all' }).length > before) raises++;
          return entry;
        }) as typeof ledger.raiseOnce;

        let nonce = 0;
        const transport = new FakeTransport();
        const service = new DecisionCardService({
          transport,
          ownerIds: [OWNER],
          ledger,
          now: () => NOW,
          signer: null,
          ui: UI,
          nonce: () => (++nonce).toString(16).padStart(8, '0'),
          pendingQuestions: () => ({ ok: true, questions: [] }) as never,
        });
        const pr: PrInfo = {
          number: opts.prNum,
          head: H1,
          base: 'main',
          draft: false,
          state: 'OPEN',
          title: `sim ${opts.prNum}`,
          author: 'TC',
          files: ['src/sim/x.ts'],
        };
        const ports: ReviewWaiverPorts = {
          now: () => NOW,
          stateRoot,
          listPrs: async () => [pr],
          hasFail: () => true,
          admission: (p) => reviewAdmission({
            pr: p.number,
            head: p.head,
            title: p.title,
            labels: [],
            files: p.files,
            landHold: null,
            pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
            reviews: [{ head: H1, verdict: 'FAIL', reviewer, at: FAIL_AT }],
            waivers: readReviewWaivers(stateRoot, hold, p.number),
            carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }),
          }, hold),
          pregate: opts.pregate,
          review: () => opts.review,
          securityPathContact: () => false,
          comments: async (n) => [{
            at: RATIONALE_AT,
            author: 'claude-op',
            url: `https://example.test/pull/${n}#c1`,
            text: '[review-over-strict]\n1. [over-strict] edge-case test only — no runtime path changes',
          }],
          comment: async () => true,
          prState: async () => 'OPEN',
          prNow: async (n) => (n === pr.number ? pr : null),
          prUrl: (n) => `https://example.test/pull/${n}`,
          diffStats: () => '1 file changed',
          ledger,
          cardMessage: (id) => {
            try {
              const s = JSON.parse(readFileSync(join(decDir, 'cards-telegram.json'), 'utf8')) as { cards: Record<string, { refs: CardRef[] }> };
              return s.cards[id]?.refs[0]?.message ?? null;
            } catch { return null; }
          },
          cardStatus: (id, line) => appendCardStatus(dirname(dirname(ledger.path)), id, line, NOW),
          crownIds: () => [OWNER],
          sendBack: async () => ({ mailed: true, commented: true }),
          digest: async () => true,
          reviewHoldPolicy: () => hold,
          callLLM: null,
        };
        return {
          stateRoot,
          policyPath,
          ledger,
          service,
          transport,
          ports,
          pr,
          raises: () => raises,
        };
      };

      const nonSecReview: ReviewFact = { securityFindings: [], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT };
      const sec4Review: ReviewFact = { securityFindings: ['auth:bypass token check'], mustFix: ['Missing edge-case test'], reviewer, failAt: FAIL_AT };
      const green: PregateFact = { status: 'LIGHT_PASS_NOT_FULL_GATE', head: H1, carried: false };

      // 1) Non-security review FAIL → auto-waived, 0 decisions raises, 0 대표 cards
      const w1 = makeWorld('non-security', { prNum: 71001, pregate: () => green, review: nonSecReview });
      const r1 = await runReviewWaiver(w1.ports, undefined, { policyPath: w1.policyPath, root: join(w1.stateRoot, 'graph') });
      await w1.service.tick();
      const waivers1 = readReviewWaivers(w1.stateRoot, hold, 71001);
      const admit1 = await w1.ports.admission(w1.pr);
      const loaded1 = tryLoadReviewWaiverPolicy(w1.policyPath);
      const audit1 = loaded1.ok ? readAudit(w1.stateRoot, loaded1.policy) : [];

      // 2a) pregate RED → 0 cards, 0 decisions raises, exactly 1 repair queue row
      const w2a = makeWorld('pregate-red', { prNum: 71002, pregate: () => ({ status: 'RED', head: H1, carried: false }), review: nonSecReview });
      const r2a1 = await runReviewWaiver(w2a.ports, undefined, { policyPath: w2a.policyPath, root: join(w2a.stateRoot, 'graph-1') });
      const r2a2 = await runReviewWaiver(w2a.ports, undefined, { policyPath: w2a.policyPath, root: join(w2a.stateRoot, 'graph-2') });
      await w2a.service.tick();
      const queue2a = readLedger(w2a.stateRoot).filter(row => row.event === 'review-waiver-repair');

      // 2b) missing receipt → 0 cards, 0 decisions raises, exactly 1 re-pregate queue row
      const w2b = makeWorld('missing-receipt', { prNum: 71003, pregate: () => null, review: nonSecReview });
      const r2b1 = await runReviewWaiver(w2b.ports, undefined, { policyPath: w2b.policyPath, root: join(w2b.stateRoot, 'graph-1') });
      const r2b2 = await runReviewWaiver(w2b.ports, undefined, { policyPath: w2b.policyPath, root: join(w2b.stateRoot, 'graph-2') });
      await w2b.service.tick();
      const queue2b = readLedger(w2b.stateRoot).filter(row => row.event === 'review-waiver-repair');

      // 3) Real defect in 4 security categories → 1 대표 card
      const w3 = makeWorld('security-4', { prNum: 71004, pregate: () => green, review: sec4Review });
      const r3 = await runReviewWaiver(w3.ports, undefined, { policyPath: w3.policyPath, root: join(w3.stateRoot, 'graph') });
      await w3.service.tick();
      const cards3 = w3.ledger.list({ status: 'all' });

      // 4a) Unreadable delegation file → 0 cards, 0 decisions raises, fail-closed waiting state
      const w4a = makeWorld('unreadable-delegation', { prNum: 71005, pregate: () => green, review: sec4Review });
      const unreadablePath = join(w4a.stateRoot, 'missing-delegation.yaml');
      const r4a = await runReviewWaiver(w4a.ports, undefined, { policyPath: unreadablePath, root: join(w4a.stateRoot, 'graph') });
      await w4a.service.tick();

      // 4b) Missing granted_at (at) field in delegation file → 0 cards, 0 decisions raises, fail-closed waiting state
      const w4b = makeWorld('missing-at', { prNum: 71006, pregate: () => green, review: sec4Review });
      const noAtPath = join(w4b.stateRoot, 'no-at.yaml');
      writeFileSync(noAtPath, delegationYaml.replace(/\n\s*granted_at:.*\n/, '\n'));
      const loadNoAt = tryLoadReviewWaiverPolicy(noAtPath);
      const r4b = await runReviewWaiver(w4b.ports, undefined, { policyPath: noAtPath, root: join(w4b.stateRoot, 'graph') });
      await w4b.service.tick();

      ctx.recorder.event('review-waiver-no-crown-card:observed', {
        nonSecurity: { status: r1.status, waived: r1.waived.length, raises: w1.raises(), cards: w1.ledger.list({ status: 'all' }).length, sent: w1.transport.sent.length, admit: admit1?.admit ?? false },
        pregateRed: { status: r2a1.status, raises: w2a.raises(), cards: w2a.ledger.list({ status: 'all' }).length, sent: w2a.transport.sent.length, repairFirst: r2a1.repair.length, repairSecond: r2a2.repair.length, queueRows: queue2a.length },
        missingReceipt: { status: r2b1.status, raises: w2b.raises(), cards: w2b.ledger.list({ status: 'all' }).length, sent: w2b.transport.sent.length, repairFirst: r2b1.repair.length, repairSecond: r2b2.repair.length, queueRows: queue2b.length, nextOwner: queue2b[0]?.next?.owner },
        security4: { status: r3.status, waived: r3.waived.length, raises: w3.raises(), cards: cards3.length, sent: w3.transport.sent.length, refs: cards3[0]?.refs },
        unreadableDelegation: { status: r4a.status, raises: w4a.raises(), cards: w4a.ledger.list({ status: 'all' }).length, sent: w4a.transport.sent.length, waiting: r4a.waiting, line: reviewWaiverLine(r4a) },
        missingAt: { loadOk: loadNoAt.ok, status: r4b.status, raises: w4b.raises(), cards: w4b.ledger.list({ status: 'all' }).length, sent: w4b.transport.sent.length, waiting: r4b.waiting, line: reviewWaiverLine(r4b) },
      });

      const problems = [
        // 1) Non-security review FAIL
        r1.status !== 'done' ? `non-security status ${r1.status}` : '',
        r1.waived.length !== 1 || r1.waived[0]!.pr !== 71001 ? `non-security not waived (${r1.waived.length})` : '',
        w1.raises() !== 0 ? `non-security raised ${w1.raises()} decisions (want 0)` : '',
        w1.ledger.list({ status: 'all' }).length !== 0 ? 'non-security created a decision card' : '',
        w1.transport.sent.length !== 0 ? 'non-security sent a telegram card' : '',
        countNonSecurityWaiverCardsInJsonl(w1.ledger.path) !== 0 ? 'non-security wrote kind:review-waiver category:other card' : '',
        waivers1.length !== 1 || !admit1?.admit || !audit1.length ? 'non-security waiver not admitted or audited' : '',
        // 2a) pregate RED
        r2a1.status !== 'done' ? `pregate RED status ${r2a1.status}` : '',
        w2a.raises() !== 0 || w2a.ledger.list({ status: 'all' }).length !== 0 || w2a.transport.sent.length !== 0 ? 'pregate RED raised a card' : '',
        r2a1.repair.length !== 1 || r2a2.repair.length !== 0 || queue2a.length !== 1 ? `pregate RED queue rows ${queue2a.length} (want 1)` : '',
        // 2b) missing receipt
        r2b1.status !== 'done' ? `missing receipt status ${r2b1.status}` : '',
        w2b.raises() !== 0 || w2b.ledger.list({ status: 'all' }).length !== 0 || w2b.transport.sent.length !== 0 ? 'missing receipt raised a card' : '',
        r2b1.repair.length !== 1 || r2b2.repair.length !== 0 || queue2b.length !== 1 || queue2b[0]?.next?.owner !== 'land-graph'
          ? `missing receipt re-pregate queue rows ${queue2b.length} owner=${queue2b[0]?.next?.owner ?? 'none'}` : '',
        // 3) security-4 real defect
        r3.status !== 'done' || r3.waived.length !== 0 ? 'security-4 was not evaluated or was waived' : '',
        w3.raises() !== 1 || cards3.length !== 1 || w3.transport.sent.length !== 1
          ? `security-4 cards raises=${w3.raises()} ledger=${cards3.length} sent=${w3.transport.sent.length} (want 1)` : '',
        !cards3[0]?.refs?.includes('kind:review-waiver') || !cards3[0]?.refs?.includes('class:security')
          ? 'security-4 card missing kind:review-waiver or class:security ref' : '',
        // 4a) unreadable delegation file
        r4a.status !== 'waiting' || w4a.raises() !== 0 || w4a.ledger.list({ status: 'all' }).length !== 0 || w4a.transport.sent.length !== 0
          ? `unreadable delegation did not wait with 0 cards (status=${r4a.status})` : '',
        r4a.waiting.length !== 1 || !r4a.waiting[0]!.why.startsWith('fail-closed:') || !reviewWaiverLine(r4a).includes('fail-closed')
          ? 'unreadable delegation missing fail-closed waiting state' : '',
        // 4b) missing granted_at (at)
        loadNoAt.ok ? 'missing granted_at unexpectedly loaded' : '',
        r4b.status !== 'waiting' || w4b.raises() !== 0 || w4b.ledger.list({ status: 'all' }).length !== 0 || w4b.transport.sent.length !== 0
          ? `missing granted_at did not wait with 0 cards (status=${r4b.status})` : '',
        r4b.waiting.length !== 1 || !r4b.waiting[0]!.why.startsWith('fail-closed:') || !r4b.waiting[0]!.why.includes('granted_at')
          ? 'missing granted_at missing fail-closed waiting state' : '',
      ].filter(Boolean);

      if (problems.length) return { ok: false, diff: problems.join(' · '), reason: problems[0]! };
      return { ok: true };
    },
  },
];
