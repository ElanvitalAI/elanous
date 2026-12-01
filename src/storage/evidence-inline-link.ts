// CHAT-EVIDENCE-CARDS (0.4.12 P1):
// Member file space (files--<handle>) inline viewer link builder backed by
// immutable generation-pinned tokens in `member-share-link.ts`.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  assertMemberObjectKey,
  createMemberShareLink,
  type MemberShareLedger,
  type MemberShareRecord,
} from './member-share-link.js';

export type EvidenceEventKind = 'landed' | 'green' | 'demo_ready' | 'published';
export type EvidenceArtifactKind = 'els_snapshot' | 'pdf' | 'recording';

export interface ChatEvidenceCardPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly fileSpaceHostPrefix: string;
  readonly fileSpaceBaseDomain: string;
  readonly defaultShareTtlMs: number;
  readonly requireInlineDisposition: boolean;
  readonly maxArtifactsPerCard: number;
  readonly allowedEventKinds: readonly EvidenceEventKind[];
  readonly allowedArtifactKinds: readonly EvidenceArtifactKind[];
  readonly mimeTypes: Readonly<Record<EvidenceArtifactKind, string>>;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/chat-evidence-cards.yaml',
);

export function loadChatEvidenceCardPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): ChatEvidenceCardPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<ChatEvidenceCardPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`chat-evidence-cards policy invalid at ${policyPath}`);
  }
  if (
    typeof raw.defaultShareTtlMs !== 'number' ||
    !Number.isFinite(raw.defaultShareTtlMs) ||
    raw.defaultShareTtlMs <= 0 ||
    typeof raw.maxArtifactsPerCard !== 'number' ||
    !Number.isFinite(raw.maxArtifactsPerCard) ||
    raw.maxArtifactsPerCard < 1
  ) {
    throw new Error(`chat-evidence-cards numeric policy fields invalid at ${policyPath}`);
  }
  const mimeTypes = raw.mimeTypes;
  if (
    !mimeTypes ||
    typeof mimeTypes.els_snapshot !== 'string' ||
    typeof mimeTypes.pdf !== 'string' ||
    typeof mimeTypes.recording !== 'string'
  ) {
    throw new Error(`chat-evidence-cards mimeTypes invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'chat-evidence-cards',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'CHAT-EVIDENCE-CARDS',
    fileSpaceHostPrefix:
      typeof raw.fileSpaceHostPrefix === 'string' && raw.fileSpaceHostPrefix.trim()
        ? raw.fileSpaceHostPrefix.trim()
        : 'files--',
    fileSpaceBaseDomain:
      typeof raw.fileSpaceBaseDomain === 'string' && raw.fileSpaceBaseDomain.trim()
        ? raw.fileSpaceBaseDomain.trim()
        : 'elanous.ai',
    defaultShareTtlMs: Math.floor(raw.defaultShareTtlMs),
    requireInlineDisposition: raw.requireInlineDisposition !== false,
    maxArtifactsPerCard: Math.floor(raw.maxArtifactsPerCard),
    allowedEventKinds: Array.isArray(raw.allowedEventKinds)
      ? (raw.allowedEventKinds as EvidenceEventKind[])
      : ['landed', 'green', 'demo_ready', 'published'],
    allowedArtifactKinds: Array.isArray(raw.allowedArtifactKinds)
      ? (raw.allowedArtifactKinds as EvidenceArtifactKind[])
      : ['els_snapshot', 'pdf', 'recording'],
    mimeTypes: {
      els_snapshot: mimeTypes.els_snapshot,
      pdf: mimeTypes.pdf,
      recording: mimeTypes.recording,
    },
  };
}

const VALID_HANDLE = /^[a-z0-9][a-z0-9-]{0,38}$/;

export function assertMemberHandle(handle: string): string {
  const normalized = handle.trim().toLowerCase();
  if (!VALID_HANDLE.test(normalized)) {
    throw new Error(`invalid member file-space handle: '${handle}'`);
  }
  return normalized;
}

export interface EvidenceArtifactSpec {
  readonly kind: EvidenceArtifactKind;
  readonly label: string;
  readonly objectKey: string;
  readonly generation: string;
  readonly fileName?: string;
}

export interface IssueEvidenceInlineLinkOpts {
  readonly ledger: MemberShareLedger;
  readonly memberHandle: string;
  readonly ownerMemberId: string;
  readonly artifact: EvidenceArtifactSpec;
  readonly now: number;
  readonly ttlMs?: number;
  readonly policy?: ChatEvidenceCardPolicy;
}

export interface EvidenceInlineLink {
  readonly kind: EvidenceArtifactKind;
  readonly label: string;
  readonly memberHandle: string;
  readonly objectKey: string;
  readonly generation: string;
  readonly url: string;
  readonly token: string;
  readonly contentType: string;
  readonly contentDisposition: string;
  readonly expiresAtMs: number;
}

function safeFileNameFromKey(objectKey: string, explicit?: string): string {
  const candidate = (explicit?.trim() || objectKey.split('/').at(-1) || 'evidence').replace(
    /[^A-Za-z0-9._-]/g,
    '_',
  );
  return candidate || 'evidence';
}

/**
 * Issue a generation-bound member share link hosted on `https://files--<handle>.<domain>`
 * with `disposition=inline` and explicit mobile-friendly `Content-Disposition: inline` metadata.
 */
export function issueEvidenceInlineLink(opts: IssueEvidenceInlineLinkOpts): EvidenceInlineLink {
  const policy = opts.policy ?? loadChatEvidenceCardPolicy();
  const handle = assertMemberHandle(opts.memberHandle);
  if (!policy.allowedArtifactKinds.includes(opts.artifact.kind)) {
    throw new Error(`unsupported evidence artifact kind: '${String(opts.artifact.kind)}'`);
  }
  const canonicalKey = assertMemberObjectKey(opts.artifact.objectKey);
  const label = opts.artifact.label.trim();
  if (!label) {
    throw new Error('evidence artifact label must be non-empty');
  }
  const share: MemberShareRecord = createMemberShareLink(opts.ledger, canonicalKey, {
    ownerMemberId: opts.ownerMemberId,
    generation: opts.artifact.generation,
    now: opts.now,
    ttlMs: opts.ttlMs ?? policy.defaultShareTtlMs,
  });

  const fileName = safeFileNameFromKey(canonicalKey, opts.artifact.fileName);
  const host = `${policy.fileSpaceHostPrefix}${handle}.${policy.fileSpaceBaseDomain}`;
  const query = policy.requireInlineDisposition ? '?disposition=inline' : '';
  const url = `https://${host}/v1/share/${encodeURIComponent(share.token)}/${encodeURIComponent(fileName)}${query}`;
  const contentType = policy.mimeTypes[opts.artifact.kind];
  const contentDisposition = policy.requireInlineDisposition
    ? `inline; filename="${fileName}"`
    : `attachment; filename="${fileName}"`;

  return {
    kind: opts.artifact.kind,
    label,
    memberHandle: handle,
    objectKey: share.objectKey,
    generation: share.generation,
    url,
    token: share.token,
    contentType,
    contentDisposition,
    expiresAtMs: share.expiresAtMs,
  };
}
