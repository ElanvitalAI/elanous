// WEAVE-FREEZE-APPEND (0.4.13 · WEAVE-DYNAMIC-ELAN §2b·§2c) — the run-end diff strip on the weave head (no DOM).
// «이 런에서 생긴 변경 N» · rows (purple dashed = appended during the run) · [이번만](default) · [굳히기] · [버리기].
// After [굳히기] the strip shows the proposal's checks; [적용] is enabled only for a person and only when every check
// passes — a supervisor or an Elan sees the proposal but never the button (대표 §9-2 recommendation).
import type { FreezeProposal, FreezeStrip } from '../../../../../src/graph-v2/author/weave-freeze-types';

export interface FreezeRow { readonly eventId: string; readonly text: string; readonly why: string; readonly discardedBefore: boolean }
export interface FreezeStripView {
  readonly title: string;
  readonly rows: readonly FreezeRow[];
  readonly buttons: readonly { readonly choice: 'once' | 'freeze' | 'discard'; readonly label: string; readonly primary: boolean }[];
}

const LABELS = { once: '이번만', freeze: '굳히기', discard: '버리기' } as const;

export function freezeStripView(strip: FreezeStrip): FreezeStripView {
  return {
    title: strip.title,
    rows: strip.changes.map((c) => ({
      eventId: c.eventId,
      text: c.kind === 'node-added' ? `+ ${c.node} (${c.type})` : `${c.from}${c.outcome ? `:${c.outcome}` : ''} ${c.was || '∅'} → ${c.to}`,
      why: `${c.by} · ${c.reason}`,
      discardedBefore: c.discardedBefore,
    })),
    buttons: strip.choices.map((choice) => ({ choice, label: LABELS[choice], primary: choice === strip.defaultChoice })),
  };
}

export interface ApplyButton { readonly visible: boolean; readonly enabled: boolean; readonly reason?: string }

/** [적용] for this viewer: hidden for a non-person, disabled with the first issue when a check fails. */
export function applyButton(proposal: FreezeProposal, viewer: { readonly kind: 'person' | 'elan' | 'supervisor' }): ApplyButton {
  if (viewer.kind !== 'person') return { visible: false, enabled: false, reason: '적용은 사람만' };
  if (!proposal.applicable) {
    const first = proposal.issues[0];
    return { visible: true, enabled: false, reason: first ? `${first.check}: ${first.message}` : '검증 실패' };
  }
  return { visible: true, enabled: true };
}
