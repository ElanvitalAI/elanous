// CHECK-MEMORY-BOX — the one place that puts a check in its own memory limit on a Linux host (scripts/land/check-box.sh).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface CheckBox { readonly program: string; readonly args: readonly [gb: string, reserveGb: string, seat: string] }

/** The box's program and its two sizes · null = the policy has no box. */
export function checkBox(slots: { boxGb?: number; memReserveGb: number; memGb?: Readonly<Record<string, number>>; waitSec?: number; pollSec?: number } | undefined): CheckBox | null {
  return slots?.boxGb ? { program: readFileSync(resolve(import.meta.dir, '../../scripts/land/check-box.sh'), 'utf8'), args: [String(slots.boxGb), String(Math.ceil(slots.memReserveGb)), [Math.round((slots.memGb?.gates ?? 0) * 1024), slots.waitSec ?? 0, slots.pollSec ?? 1].join(':')] } : null;
}

/** What the box said when a check went over its memory. Such a check measured nothing, whatever else it printed. */
export function overMemory(stderr: string): string | null {
  const m = /^CHECK_BOX_MEMORY (.*)$/mu.exec(stderr);
  if (!m) return null;
  const steps = [...stderr.slice(0, m.index).matchAll(/^__CHEAP_STEP__ ([a-z-]+)$/gmu)];
  const step = steps.at(-1)?.[1];
  return step ? `memory: ${step} ${m[1]}` : `memory: ${m[1]}`;
}
