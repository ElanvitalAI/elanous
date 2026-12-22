// CHECK-MEMORY-BOX — the one place that puts a check in its own memory limit on a Linux host (scripts/land/check-box.sh).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface CheckBox { readonly program: string; readonly args: readonly [gb: string, reserveGb: string] }

/** The box's program and its two sizes · null = the policy has no box. */
export function checkBox(slots: { boxGb?: number; memReserveGb: number } | undefined): CheckBox | null {
  return slots?.boxGb ? { program: readFileSync(resolve(import.meta.dir, '../../scripts/land/check-box.sh'), 'utf8'), args: [String(slots.boxGb), String(Math.ceil(slots.memReserveGb))] } : null;
}

/** What the box said when a check went over its memory. Such a check measured nothing, whatever else it printed. */
export function overMemory(stderr: string): string | null {
  const m = /^CHECK_BOX_MEMORY (.*)$/mu.exec(stderr);
  return m && `memory: ${m[1]}`;
}
