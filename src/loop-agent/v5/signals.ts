// Elan signals — one line on the shared state board, never a mail (RFC §0a «세포는 우편을 보내지 않는다» · FEDERATION-SHARED-STATE).
// The owner of a line is what the world's receptor resolver answers at emit time (the resolver is another unit's function —
// LOOP-V5-RECEPTOR-AUTOWIRE plugs it in through ElanWorld.receptors). No resolver, or no owner → the line is `held` (kept, never
// dropped). No board (the minimal world) → the line goes to the log only.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElanSignalKind } from './task-spec.js';
import type { ElanWorld } from './world.js';

export interface ElanSignal {
  readonly seq: number;
  readonly at: string;
  readonly kind: ElanSignalKind;
  readonly elan: string;
  readonly template: string;
  readonly body: string;
  readonly owner: string | null;
  readonly subscribers: readonly string[];
  /** No owner resolved — kept for the next resolver run (lost 0). */
  readonly held: boolean;
  /** Where it went: the board file or the log. */
  readonly to: 'board' | 'log' | 'nexus';
  readonly source?: string;
}

export interface ElanSignalPort {
  emit(kind: ElanSignalKind, body: string): ElanSignal;
  readonly sent: readonly ElanSignal[];
}

export function createSignalPort(input: { world: ElanWorld; elan: string; template: string; now: () => Date; remote?: (signal: ElanSignal) => void; log: (event: string, data: Record<string, unknown>) => void }): ElanSignalPort {
  const sent: ElanSignal[] = [];
  return {
    sent,
    emit(kind, body) {
      let owner: string | null = null; let subscribers: readonly string[] = [];
      try {
        const r = input.world.receptors?.(kind) ?? null;
        if (r) { owner = r.owner; subscribers = r.subscribers; }
      } catch { /* resolver failure = held */ }
      const line: ElanSignal = { seq: sent.length + 1, at: input.now().toISOString(), kind, elan: input.elan, template: input.template, body,
        owner, subscribers, held: owner === null, to: input.remote ? 'nexus' : input.world.signalBoard ? 'board' : 'log' };
      if (input.remote) input.remote(line);
      else if (input.world.signalBoard) {
        try {
          mkdirSync(dirname(input.world.signalBoard), { recursive: true });
          appendFileSync(input.world.signalBoard, `${JSON.stringify(line)}\n`);
        } catch (error) {
          input.log('elan.signal.board-failed', { kind, error: error instanceof Error ? error.message : String(error) });
        }
      }
      input.log('elan.signal', { kind, elan: input.elan, owner, held: line.held, to: line.to });
      sent.push(line);
      return line;
    },
  };
}
