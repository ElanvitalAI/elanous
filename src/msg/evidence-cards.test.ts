import { describe, expect, test } from 'bun:test';
import {
  resolveMemberShareLink,
  type MemberShareLedger,
} from '../storage/member-share-link.js';
import { loadChatEvidenceCardPolicy } from '../storage/evidence-inline-link.js';
import {
  buildEvidenceCard,
  publishEvidenceCard,
  renderDiscordEvidenceEmbed,
  renderTelegramEvidenceCard,
  type EvidenceCardDispatchAdapter,
} from './evidence-cards.js';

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

describe('CHAT-EVIDENCE-CARDS', () => {
  test('loads policy YAML with member file space prefix and inline disposition defaults', () => {
    const policy = loadChatEvidenceCardPolicy();
    expect(policy.cellId).toBe('CHAT-EVIDENCE-CARDS');
    expect(policy.fileSpaceHostPrefix).toBe('files--');
    expect(policy.requireInlineDisposition).toBe(true);
    expect(policy.allowedEventKinds).toEqual(['landed', 'green', 'demo_ready', 'published']);
    expect(policy.allowedArtifactKinds).toEqual(['els_snapshot', 'pdf', 'recording']);
  });

  test('builds evidence cards for landed/green/demo_ready/published with inline files--<handle> links', async () => {
    const ledger = createMemoryLedger();
    const now = 2_000_000;
    const card = buildEvidenceCard(
      {
        eventKind: 'demo_ready',
        ref: 'cell:CHAT-EVIDENCE-CARDS',
        title: 'Release rehearsal demo READY',
        summary: 'All 3 evidence artifacts uploaded and verified.',
        memberHandle: 'alpha-ops',
        ownerMemberId: 'member-alpha',
        now,
        artifacts: [
          {
            kind: 'els_snapshot',
            label: 'Cockpit snapshot',
            objectKey: 'members/member-alpha/public/demo/cockpit.svg',
            generation: 'gen-101',
          },
          {
            kind: 'pdf',
            label: 'Gate summary PDF',
            objectKey: 'members/member-alpha/public/demo/summary.pdf',
            generation: 'gen-102',
          },
          {
            kind: 'recording',
            label: 'Walkthrough video',
            objectKey: 'members/member-alpha/public/demo/demo.mp4',
            generation: 'gen-103',
          },
        ],
      },
      { ledger },
    );

    expect(card.badge).toBe('DEMO READY');
    expect(card.links).toHaveLength(3);
    for (const link of card.links) {
      expect(link.url.startsWith('https://files--alpha-ops.elanous.ai/v1/share/mfs1_')).toBe(true);
      expect(link.url.endsWith('?disposition=inline')).toBe(true);
      expect(link.contentDisposition.startsWith('inline;')).toBe(true);
      const resolved = resolveMemberShareLink(ledger, link.token, { now: now + 1000 });
      expect(resolved.objectKey).toBe(link.objectKey);
      expect(resolved.generation).toBe(link.generation);
      expect(resolved.ownerMemberId).toBe('member-alpha');
    }

    const tgText = renderTelegramEvidenceCard(card);
    expect(tgText).toContain('[DEMO READY]');
    expect(tgText).toContain('files--alpha-ops.elanous.ai');
    expect(tgText).toContain('disposition=inline');

    const dcEmbed = renderDiscordEvidenceEmbed(card);
    expect(dcEmbed.title).toContain('[DEMO READY]');
    expect(dcEmbed.fields).toHaveLength(3);
    expect(dcEmbed.fields[0]?.value).toContain('Open inline');

    const delivered: string[] = [];
    const adapters: EvidenceCardDispatchAdapter[] = [
      {
        channel: 'telegram',
        sendCard: async (p) => {
          delivered.push(`tg:${p.telegramText?.includes('Cockpit snapshot')}`);
          return { ok: true, messageId: 'tg-1' };
        },
      },
      {
        channel: 'discord',
        sendCard: async (p) => {
          delivered.push(`dc:${p.discordEmbed?.fields.length}`);
          return { ok: true, messageId: 'dc-1' };
        },
      },
    ];
    const receipts = await publishEvidenceCard(card, adapters);
    expect(receipts.map((r) => `${r.channel}:${r.ok}`)).toEqual(['telegram:true', 'discord:true']);
    expect(delivered).toEqual(['tg:true', 'dc:3']);
  });

  test('fails closed on traversal objectKey, invalid handle, and empty artifact list', () => {
    const ledger = createMemoryLedger();
    const now = 3_000_000;

    expect(() =>
      buildEvidenceCard(
        {
          eventKind: 'landed',
          ref: 'pr:100',
          title: 'Bad key',
          summary: 'Should fail',
          memberHandle: 'alpha-ops',
          ownerMemberId: 'member-alpha',
          now,
          artifacts: [
            {
              kind: 'pdf',
              label: 'Escape',
              objectKey: 'members/member-alpha/public/../secret.pdf',
              generation: 'gen-1',
            },
          ],
        },
        { ledger },
      ),
    ).toThrow('invalid member object key');

    expect(() =>
      buildEvidenceCard(
        {
          eventKind: 'green',
          ref: 'pr:101',
          title: 'Bad handle',
          summary: 'Should fail',
          memberHandle: 'bad handle!',
          ownerMemberId: 'member-alpha',
          now,
          artifacts: [
            {
              kind: 'els_snapshot',
              label: 'Snap',
              objectKey: 'members/member-alpha/public/snap.svg',
              generation: 'gen-2',
            },
          ],
        },
        { ledger },
      ),
    ).toThrow('invalid member file-space handle');

    expect(() =>
      buildEvidenceCard(
        {
          eventKind: 'published',
          ref: 'pub:1',
          title: 'No artifacts',
          summary: 'Should fail',
          memberHandle: 'alpha-ops',
          ownerMemberId: 'member-alpha',
          now,
          artifacts: [],
        },
        { ledger },
      ),
    ).toThrow('at least one artifact');
  });
});
