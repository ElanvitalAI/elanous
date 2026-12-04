// CHAIN-CUT-7 — late-bound seams for the modules msg-store (and its helpers) call at runtime that import msg-store back.
//
// Situation: msg-store.ts (fanIn 295) sat in the land program's 2,036-file import SCC because three runtime calls were written as
// `require('<literal>') as typeof import('<literal>')` — steward-mail (COS door route), loops/msg-wake (seat-state root · wake
// resolver). A literal specifier (even a type-only `typeof import`) puts the target in the TypeScript program, and each target
// imports msg-store back, so every mail reader typechecked ~4,000 files.
// Answer: the calls stay lazy and behave the same, but they resolve through a non-literal specifier (the pattern in
// src/mss/logging/log-store.ts) against a local API type declared here. This file imports nothing; msg-store-seams.test.ts
// checks that each real module still satisfies its seam type and that every path resolves.

/** The steward route input msg-store builds for one arriving post (a subset of steward-mail's StewardLiveInput). */
export interface StewardRouteSeamInput {
  readonly id: number; readonly from: string; readonly to?: string | null; readonly body: string;
  readonly kind?: string | null; readonly intent?: string | null; readonly needsAck?: boolean | null; readonly priority?: number | null;
  readonly crownDirective?: string | null; readonly originDelegated?: boolean | null; readonly fromKind?: string | null;
  readonly refs?: readonly string[] | null; readonly replyTo?: number | null; readonly doneWhen?: string | null; readonly deadlineAt?: string | null;
}

/** src/kit/mail-route/steward-mail.ts as msg-store's COS door uses it. The policy is opaque here (read, then handed back). */
export interface StewardMailSeam {
  readStewardMailPolicy(): unknown;
  stewardRoute(input: StewardRouteSeamInput, policy: unknown): { readonly verdict: 'wake-now' | 'digest' | 'record-only'; readonly reason: string } | null;
}

/** src/loops/msg-wake.ts as msg-store (seat aliases) and dormant-reroute (live probe) use it. */
export interface MsgWakeSeam {
  resolveSeatStateRoot(): string;
  resolveWake(address: string, deps: never): { readonly wake: string };
}

/** Module paths relative to this file (src/msg/). Exported for the contract test. */
export const STEWARD_MAIL_MODULE: string = '../kit/mail-route/steward-mail.js';
export const MSG_WAKE_MODULE: string = '../loops/msg-wake.js';

// eslint-disable-next-line @typescript-eslint/no-require-imports
export function stewardMailSeam(): StewardMailSeam { return require(STEWARD_MAIL_MODULE) as StewardMailSeam; }
// eslint-disable-next-line @typescript-eslint/no-require-imports
export function msgWakeSeam(): MsgWakeSeam { return require(MSG_WAKE_MODULE) as MsgWakeSeam; }
