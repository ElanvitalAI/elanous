// CHAT-EVIDENCE-CARDS (0.4.12 P1):
// Turns landing, green-gate, demo READY, and publish events into rich chat evidence cards
// linking els snapshot (SVG), PDF, and recording artifacts via inline member file space URLs
// (`https://files--<handle>.<domain>/...disposition=inline`) for native mobile preview.

import { createHash } from 'node:crypto';
import type { MemberShareLedger } from '../storage/member-share-link.js';
import {
  issueEvidenceInlineLink,
  loadChatEvidenceCardPolicy,
  type ChatEvidenceCardPolicy,
  type EvidenceArtifactKind,
  type EvidenceArtifactSpec,
  type EvidenceEventKind,
  type EvidenceInlineLink,
} from '../storage/evidence-inline-link.js';

export interface BuildEvidenceCardInput {
  readonly eventKind: EvidenceEventKind;
  readonly ref: string;
  readonly title: string;
  readonly summary: string;
  readonly memberHandle: string;
  readonly ownerMemberId: string;
  readonly artifacts: readonly EvidenceArtifactSpec[];
  readonly now: number;
  readonly ttlMs?: number;
}

export interface ChatEvidenceCard {
  readonly cardId: string;
  readonly cellId: string;
  readonly eventKind: EvidenceEventKind;
  readonly badge: string;
  readonly ref: string;
  readonly title: string;
  readonly summary: string;
  readonly links: readonly EvidenceInlineLink[];
  readonly createdAtMs: number;
  readonly canonicalDigest: string;
}

export interface DiscordEmbedField {
  readonly name: string;
  readonly value: string;
  readonly inline: boolean;
}

export interface DiscordEvidenceEmbed {
  readonly title: string;
  readonly description: string;
  readonly color: number;
  readonly fields: readonly DiscordEmbedField[];
  readonly footer: { readonly text: string };
}

export interface EvidenceCardDispatchAdapter {
  readonly channel: 'telegram' | 'discord';
  readonly sendCard: (payload: {
    readonly channel: 'telegram' | 'discord';
    readonly card: ChatEvidenceCard;
    readonly telegramText?: string;
    readonly discordEmbed?: DiscordEvidenceEmbed;
  }) => Promise<{ readonly ok: boolean; readonly messageId?: string; readonly error?: string }>;
}

export interface EvidenceCardPublishReceipt {
  readonly cardId: string;
  readonly channel: 'telegram' | 'discord';
  readonly ok: boolean;
  readonly messageId?: string;
  readonly error?: string;
}

const EVENT_BADGES: Readonly<Record<EvidenceEventKind, string>> = {
  landed: 'LANDED',
  green: 'PREGATE-GREEN',
  demo_ready: 'DEMO READY',
  published: 'PUBLISHED',
};

const EVENT_DISCORD_COLORS: Readonly<Record<EvidenceEventKind, number>> = {
  landed: 0x2ecc71,
  green: 0x1abc9c,
  demo_ready: 0x3498db,
  published: 0x9b59b6,
};

const ARTIFACT_LABELS: Readonly<Record<EvidenceArtifactKind, string>> = {
  els_snapshot: 'els snapshot (SVG)',
  pdf: 'PDF report',
  recording: 'Recording',
};

/**
 * Build an immutable, verifiable chat evidence card with inline member file-space links.
 */
export function buildEvidenceCard(
  input: BuildEvidenceCardInput,
  opts: { readonly ledger: MemberShareLedger; readonly policy?: ChatEvidenceCardPolicy },
): ChatEvidenceCard {
  const policy = opts.policy ?? loadChatEvidenceCardPolicy();
  if (!policy.allowedEventKinds.includes(input.eventKind)) {
    throw new Error(`unsupported evidence event kind: '${String(input.eventKind)}'`);
  }
  const ref = input.ref.trim();
  const title = input.title.trim();
  const summary = input.summary.trim();
  if (!ref || !title) {
    throw new Error('evidence card requires non-empty ref and title');
  }
  if (input.artifacts.length === 0) {
    throw new Error('evidence card requires at least one artifact');
  }
  if (input.artifacts.length > policy.maxArtifactsPerCard) {
    throw new Error(
      `evidence card artifact count ${input.artifacts.length} exceeds policy limit ${policy.maxArtifactsPerCard}`,
    );
  }

  const links = input.artifacts.map((artifact) =>
    issueEvidenceInlineLink({
      ledger: opts.ledger,
      memberHandle: input.memberHandle,
      ownerMemberId: input.ownerMemberId,
      artifact,
      now: input.now,
      ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
      policy,
    }),
  );

  const canonicalPayload = {
    eventKind: input.eventKind,
    ref,
    title,
    summary,
    artifacts: links.map((l) => ({
      kind: l.kind,
      label: l.label,
      objectKey: l.objectKey,
      generation: l.generation,
      contentType: l.contentType,
      contentDisposition: l.contentDisposition,
    })),
  };
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(canonicalPayload))
    .digest('hex');
  const cardId = `evc-${input.eventKind}-${canonicalDigest.slice(0, 12)}`;

  return {
    cardId,
    cellId: policy.cellId,
    eventKind: input.eventKind,
    badge: EVENT_BADGES[input.eventKind],
    ref,
    title,
    summary,
    links,
    createdAtMs: input.now,
    canonicalDigest,
  };
}

/**
 * Render an evidence card for Telegram with clickable inline viewer URLs.
 */
export function renderTelegramEvidenceCard(card: ChatEvidenceCard): string {
  const lines: string[] = [`[${card.badge}] ${card.title} (${card.ref})`];
  if (card.summary) lines.push(card.summary);
  for (const link of card.links) {
    const kindLabel = ARTIFACT_LABELS[link.kind];
    lines.push(`- ${link.label} [${kindLabel} · inline]: ${link.url}`);
  }
  lines.push(`card=${card.cardId}`);
  return lines.join('\n');
}

/**
 * Render an evidence card as a structured Discord embed with inline viewer URLs.
 */
export function renderDiscordEvidenceEmbed(card: ChatEvidenceCard): DiscordEvidenceEmbed {
  return {
    title: `[${card.badge}] ${card.title}`,
    description: card.summary || card.ref,
    color: EVENT_DISCORD_COLORS[card.eventKind],
    fields: card.links.map((link) => ({
      name: `${link.label} (${ARTIFACT_LABELS[link.kind]})`,
      value: `[Open inline](${link.url}) · \`${link.contentType}\``,
      inline: false,
    })),
    footer: { text: `${card.ref} · ${card.cardId}` },
  };
}

/**
 * Publish an evidence card to one or more chat channel adapters (Telegram / Discord)
 * and return structured per-channel receipts.
 */
export async function publishEvidenceCard(
  card: ChatEvidenceCard,
  adapters: readonly EvidenceCardDispatchAdapter[],
): Promise<readonly EvidenceCardPublishReceipt[]> {
  const telegramText = renderTelegramEvidenceCard(card);
  const discordEmbed = renderDiscordEvidenceEmbed(card);
  const receipts: EvidenceCardPublishReceipt[] = [];

  for (const adapter of adapters) {
    try {
      const res = await adapter.sendCard({
        channel: adapter.channel,
        card,
        ...(adapter.channel === 'telegram' ? { telegramText } : { discordEmbed }),
      });
      receipts.push({
        cardId: card.cardId,
        channel: adapter.channel,
        ok: res.ok,
        ...(res.messageId !== undefined ? { messageId: res.messageId } : {}),
        ...(res.error !== undefined ? { error: res.error } : {}),
      });
    } catch (err) {
      receipts.push({
        cardId: card.cardId,
        channel: adapter.channel,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return receipts;
}
