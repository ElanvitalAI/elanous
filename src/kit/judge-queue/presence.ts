// JUDGE-LISTENER-KNOWS-ITS-CLOCK — when the listener that signs one cell on its record is on, and what it says when it is not.
//
// It was started only for a clock line that carries the mark `elanous-loop=graph-trigger-tick`. Since the headquarters moved,
// its clock line carries another mark, so the listener never started, and nothing said so. A clock line is now known by the
// command it runs, and every change between on and off leaves one line: `eln logs --category judge-flow`.
import type { HqTickGate } from '../../loops/trigger-registry.js';

export interface ClockRow {
  enabled?: number | boolean;
  command?: string | null;
  command_full?: string | null;
  raw?: string | null;
}

/** Is this an enabled schedule line that ticks the registry of `root`? A line that names another root is another instance's clock. */
export function ticksRegistryOf(row: ClockRow, root: string, mark: string): boolean {
  if (row.enabled !== undefined && !row.enabled) return false;
  const text = row.command_full || row.command || row.raw || '', line = text.replace(/(?:^|\s)#.*$/u, '');
  if (!/\bloop trigger tick\b/u.test(line) ? !line.trim() || !text.includes(mark) : /\bloop trigger tick\b[^|;&]*\s--only\b/u.test(line)) return false;
  const named = /\s--state-root(?:\s+|=)(?:"([^"]+)"|'([^']+)'|([^\s'"]+))/u.exec(line);
  return !named || (named[1] ?? named[2] ?? named[3]) === root;
}

/** Find the first enabled crontab line that ticks the registry of `root` (by command or mark). */
export function findTickDriverLine(crontabText: string, root: string, mark: string): string | null {
  for (const rawLine of crontabText.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (ticksRegistryOf({ enabled: 1, command: trimmed, raw: trimmed }, root, mark)) return trimmed;
  }
  return null;
}

/** Says a state once, when it changes. */
export function sayChanges(say: (state: 'on' | 'off', why: string) => void): (state: 'on' | 'off', why: string) => void {
  let last = '';
  return (state, why) => { const next = `${state} ${why}`; if (next !== last) { last = next; say(state, why); } };
}

/**
 * Runs `start` while this host is the headquarters and stops it when it is not. The question is asked again at every check, so a
 * lease that moves takes the listener with it. A question that fails is a «no»: two headquarters must not sign at once.
 */
export function whileHeadquarters(o: { gate(): HqTickGate | Promise<HqTickGate>; start(): Promise<() => void> | (() => void); say(state: 'on' | 'off', why: string): void }): { check(): Promise<boolean>; stop(): void } {
  const say = sayChanges(o.say);
  let stopListening: (() => void) | undefined;
  let ended = false;
  const off = (why: string) => { stopListening?.(); stopListening = undefined; say('off', why); };
  let turn = Promise.resolve(false);
  const once = async (): Promise<boolean> => {
    if (ended) return false;
    let gate: HqTickGate;
    try { gate = await o.gate(); } catch (e) { gate = { run: false, reason: `the lease could not be read: ${String(e).slice(0, 160)}` }; }
    if (ended) return false;
    if (!gate.run) { off(`this host is not the headquarters (${gate.reason}${gate.holder ? `, held by ${gate.holder}` : ''})`); return false; }
    if (!stopListening) {
      try { const stop = await o.start(); if (ended) { stop(); return false; } stopListening = stop; }
      catch (e) { off(`it could not start: ${String(e).slice(0, 160)}`); return false; }
    }
    say('on', 'a cell is judged when its record arrives');
    return true;
  };
  return { check: () => (turn = turn.then(once)), stop: () => { ended = true; stopListening?.(); stopListening = undefined; } };
}
