// SIM-WORLD supervisors · CHAT-EVIDENCE-CARDS:
// Verifies evidence card creation across landed/green/demo_ready/published events with
// generation-pinned inline files--<handle> links and Telegram/Discord publishing.
import {
  resolveMemberShareLink,
  type MemberShareLedger,
} from '../../../storage/member-share-link.js';
import {
  buildEvidenceCard,
  publishEvidenceCard,
  type EvidenceCardDispatchAdapter,
} from '../../../msg/evidence-cards.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

function createMemoryLedger(): MemberShareLedger {
  let state: Record<string, unknown> | null = null;
  return {
    load: () => (state === null ? null : structuredClone(state)),
    update: (mutate) => {
      const out = mutate(state === null ? null : structuredClone(state));
      state = structuredClone(out.newState);
      return out.result;
    },
  };
}

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const ledger = createMemoryLedger();
  const now = 20_000_000 + ctx.seed * 1000;
  const events = ['landed', 'green', 'demo_ready', 'published'] as const;
  const badges: string[] = [];
  let inlineLinksVerified = 0;
  let publishedOk = 0;

  const adapters: EvidenceCardDispatchAdapter[] = [
    {
      channel: 'telegram',
      sendCard: async () => ({ ok: true, messageId: `tg-${ctx.seed}` }),
    },
    {
      channel: 'discord',
      sendCard: async () => ({ ok: true, messageId: `dc-${ctx.seed}` }),
    },
  ];

  for (const eventKind of events) {
    const card = buildEvidenceCard(
      {
        eventKind,
        ref: `ev:${eventKind}:${ctx.seed}`,
        title: `Event ${eventKind}`,
        summary: `Verified ${eventKind}`,
        memberHandle: 'sim-member',
        ownerMemberId: 'member-sim',
        now,
        artifacts: [
          {
            kind: 'els_snapshot',
            label: 'Snapshot',
            objectKey: `members/member-sim/public/${eventKind}/snap.svg`,
            generation: `g-snap-${eventKind}`,
          },
          {
            kind: 'pdf',
            label: 'Report',
            objectKey: `members/member-sim/public/${eventKind}/report.pdf`,
            generation: `g-pdf-${eventKind}`,
          },
          {
            kind: 'recording',
            label: 'Clip',
            objectKey: `members/member-sim/public/${eventKind}/clip.mp4`,
            generation: `g-vid-${eventKind}`,
          },
        ],
      },
      { ledger },
    );
    badges.push(card.badge);
    for (const link of card.links) {
      const resolved = resolveMemberShareLink(ledger, link.token, { now: now + 500 });
      if (
        resolved.objectKey === link.objectKey &&
        link.url.includes('files--sim-member.') &&
        link.url.endsWith('?disposition=inline')
      ) {
        inlineLinksVerified += 1;
      }
    }
    const receipts = await publishEvidenceCard(card, adapters);
    publishedOk += receipts.filter((r) => r.ok).length;
  }

  const obs = {
    badges,
    inlineLinksVerified,
    publishedOk,
  };
  ctx.recorder.event('sup:chat-evidence-cards', obs);

  const want = {
    badges: ['LANDED', 'PREGATE-GREEN', 'DEMO READY', 'PUBLISHED'],
    inlineLinksVerified: 12,
    publishedOk: 8,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'chat-evidence-cards-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CHAT-EVIDENCE-CARDS',
    title:
      'landed/green/demo_ready/published events build inline files--<handle> evidence cards (els snapshot, PDF, recording) and publish cleanly to Telegram and Discord',
    run: runScene,
  },
];
