// Leaf type module — the mail envelope shapes, re-exported by msg-store.ts. Imports only leaf type modules (provenance · msg-verbs)
// so modules msg-store itself imports can name MessageEnvelope without a cycle back into the store (CHAIN-CUT-7).
import type { Provenance } from '../provenance/provenance.js';
import type { MsgVerb } from './msg-verbs.js';

/** ELS-ORCH-TASK-ENVELOPE §1 — one result artifact reference (WU §4-3 `attachments[{path, sha}]` shape). */
export interface TaskResultArtifact { path: string; sha: string; }
/** ELS-ORCH-TASK-ENVELOPE §1 — the finishing result a reply carries: done/failed, artifacts, summary. */
export interface TaskResultEnvelope {
  state: 'done' | 'failed';
  artifacts?: TaskResultArtifact[];
  summary?: string;
}

export interface MessageEnvelope {
  from: string;
  to: string;
  body: string;
  kind?: string;
  replyTo?: number;
  expiresAt?: string;
  priority?: number;
  supersedes?: number;
  provenance?: Provenance;
  intent?: 'request' | 'decision' | 'info' | 'alert';
  /** MSG-THREE-VERBS (0.4.7 P1): canonical speech-act verb (`ask` | `propose` | `decide` | `fact`). */
  verb?: MsgVerb;
  refs?: string[];
  deadlineAt?: string;
  /** A217 request contract: the completion condition («done = …») a request names with its `deadlineAt`. */
  doneWhen?: string;
  needsAck?: boolean;
  crownDirective?: string;
  /** SEAT-INBOX-PROTOCOL §1b: explicit structural origin; derived from the sender when absent. */
  origin?: MessageOrigin;
  /** ELS-ORCH-TASK-ENVELOPE §1: request↔reply correlation — ties the replies of one chain (independent of `replyTo`). */
  correlationId?: string;
  /** ELS-ORCH-TASK-ENVELOPE §1: the finishing result this reply carries (done/failed · artifacts · summary). */
  result?: TaskResultEnvelope;
  /** CROWN-GOAL-APPLY: the autopilot goal this mail sets on the receiving seat (structured — the body is never parsed for it). */
  goal?: string;
  /** OP-SILENCE-TURN-MAIL: the automatic door that posted this (kit/mail-door) · absent = a seat/session turn. Defaults to the process door. */
  door?: string;
}

/**
 * SEAT-INBOX-PROTOCOL §1b: structural message origin — the person/seat/tool/system source of a
 * message. Value range matches #38108 TUI `from.kind` exactly: `human` (a person), `agent` (a
 * seat's agent body), `tool` (a tool author such as TA), `system` (hooks and infrastructure).
 */
export interface MessageOrigin {
  kind: 'human' | 'agent' | 'system' | 'tool';
  seat?: string;
  delegatedByCrown?: boolean;
}
