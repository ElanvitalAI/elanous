// Leaf type module — the decision ledger's entry shapes, moved verbatim from decision-ledger.ts (which re-exports them).
// seat/space-lead.ts names DecisionOption/RaiseInput from here without loading the ledger runtime (CHAIN-CUT-HAND-RAISE-LADDER).
import type { Versions } from '../directives/version-at.js';

export type DecisionCategory = 'secret' | 'publish' | 'money' | 'security' | 'scope' | 'irreversible' | 'other';
/** Old track letters (S·T·F·O) stay readable; seat names (OP·MK·TC·UX) are the current identities. */
export type DecisionTrack = 'S' | 'T' | 'F' | 'O' | 'OP' | 'MK' | 'TC' | 'UX';
export interface DecisionOption {
  key: string; label: string; consequence: string;
  /** The refusal: choosing it does nothing and allows nothing. Who raises the card says so; nobody reads it out of the label. It is always free to give. */
  refuses?: true;
  /** LAND-REVIEW-WAIVER-DELEGATION — reason chips: choosing this option on a card asks for one of these (or a typed reply) and
   *  the chosen reason becomes the decision note. Absent = the option decides on one tap, as before. */
  reasons?: string[];
  /** Card v2: a pre-written reason for this option (e.g. an AI draft) — one tap «… · 🤖 AI 사유로» decides with it as the note. */
  defaultReason?: string;
}
export type Recommendation = { option: string; why: string } | { skipped: true; reason: string };
/** DECISION-LEDGER-HUMAN-AUTH PR-1 — where a human decision came in. A provenance tag, not a proof (see the design). */
export const HUMAN_DECISION_VIA = ['telegram', 'discord', 'slack', 'webpush', 'slash', 'pwa', 'cli',
  /** CROWN-DECISION-CLI-OOB-CONFIRM — started in a terminal, confirmed by the owner's YES on the Telegram confirm card (out of band). */
  'cli+telegram',
  /** …or confirmed by the device owner's biometric check on the local terminal (policy-gated · never over ssh). */
  'cli+touchid'] as const;
export type HumanDecisionVia = (typeof HUMAN_DECISION_VIA)[number];
export type DecisionActor =
  | { kind: 'human'; via?: HumanDecisionVia; /** platform user id that tapped (Telegram/Discord) — an id, never a token */ platformUserId?: string; /** Authenticated device-door identity, when the response arrived through that door. */ deviceId?: string }
  | { kind: 'auto'; agent: string; track?: DecisionTrack; delegation: string; origin?: 'automation' }
  /** Recorded from a document, not decided here: never passes a human gate. */
  | { kind: 'imported'; source: string };
/** DECISION-LEDGER-HUMAN-AUTH 0.3.34 — out-of-band proof: a trust-root signature over the exact approval binding. */
export interface HumanProof { keyId: string; sig: string }
export interface DecisionEntry {
  id: string; title: string; category: DecisionCategory; scqa: { s: string; c: string; q?: string; a?: string };
  options: DecisionOption[]; recommendation: Recommendation; raisedAt?: string; importedAt?: string;
  raisedBy: { agent: string; track?: DecisionTrack; session?: string }; version?: Versions;
  status: 'open' | 'decided' | 'withdrawn'; refs?: string[];
  resume?: { questionId: string; runId?: string };
  /** Original pending question, including its newlines; SCQA fields are short summaries. */
  pendingQuestion?: string;
  /** Optional card-requested validation for an automatic answer. */
  answerCheck?: { kind: 'council-approval'; option: string; files: string[] };
  /** DEC-TG — optional deadline (UTC). Cards remind the owner two hours before it. */
  dueAt?: string;
  crossCheck?: Array<{ seat: string; at: string; note: string }>;
  crossCheckSkipped?: string;
  alternative?: string;
  dissent?: string;
  decidedAt?: string; decidedBy?: DecisionActor; choice?: string; note?: string; versionAtDecision?: Versions; proof?: HumanProof;
  withdrawnAt?: string; withdrawReason?: string;
  history: Array<{ type: 'raised' | 'options-added' | 'decided' | 'withdrawn'; at?: string; by: string; version?: Versions; choice?: string; reason?: string }>;
}
export type RaiseInput = Pick<DecisionEntry, 'title' | 'category' | 'scqa' | 'options' | 'recommendation' | 'raisedBy' | 'refs' | 'dueAt' | 'resume' | 'pendingQuestion' | 'answerCheck' | 'crossCheck' | 'crossCheckSkipped' | 'alternative' | 'dissent'> & { raisedAt?: string };
