// COPILOT-GOAL-CONDUCTOR — the ONE event stream a copilot run emits (schema v1). The desktop copilot view (DESKTOP-COPILOT-VIEW)
// and the `eln` TUI both render this stream; neither reads graph internals. Doc: 내부 문서 `COPILOT-GOAL-CONDUCTOR` §3.
// Ledger: <stateRoot>/copilot/<runId>/events.jsonl — one JSON object per line, `seq` strictly increasing from 1.
// Neutral module: no els / eln-core imports (desktop and TUI both import it).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export * from './event-schema.js';
import { COPILOT_EVENT_TYPES, COPILOT_EVENT_VERSION, type CopilotEvent, type CopilotEventBody } from './event-schema.js';

export const copilotEventsPath = (stateRoot: string, runId: string): string => join(stateRoot, 'copilot', runId, 'events.jsonl');

/** Appends events for one run (file ⊕ live listeners). A write failure never stops the run — the listener still gets the event. */
export class CopilotEventLog {
  private seq = 0;
  private readonly listeners = new Set<(e: CopilotEvent) => void>();
  constructor(readonly runId: string, readonly path: string | null, private readonly now: () => Date = () => new Date()) {
    if (path && existsSync(path)) this.seq = readCopilotEvents(path).at(-1)?.seq ?? 0;
  }
  on(listener: (e: CopilotEvent) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(body: CopilotEventBody): CopilotEvent {
    this.seq += 1;
    const event = { v: COPILOT_EVENT_VERSION, seq: this.seq, at: this.now().toISOString(), run: this.runId, ...body } as CopilotEvent;
    if (this.path) {
      try { mkdirSync(dirname(this.path), { recursive: true }); appendFileSync(this.path, `${JSON.stringify(event)}\n`); } catch { /* observation */ }
    }
    for (const l of this.listeners) { try { l(event); } catch { /* a view never fails the run */ } }
    return event;
  }
}

/** Read a run's events; unparseable or foreign-version lines are skipped (never thrown). */
export function readCopilotEvents(path: string): CopilotEvent[] {
  if (!existsSync(path)) return [];
  const out: CopilotEvent[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as CopilotEvent;
      if (e && e.v === COPILOT_EVENT_VERSION && typeof e.seq === 'number' && (COPILOT_EVENT_TYPES as readonly string[]).includes(e.type)) out.push(e);
    } catch { /* skip */ }
  }
  return out;
}
