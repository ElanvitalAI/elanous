import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import { type HandExecutionEvent } from '../../src/kit/hand-ledger/events.js';
import { type Hand1dEventKind } from '../../src/acp/codex-hand-event-adapter.js';

export const SIM_LOCAL_HOST = 'host-a';
export const SIM_UP_HOST = 'host-b';
export const SIM_DOWN_HOST = 'host-c';
export const SIM_ASKING_PANE = 'pa1';
const SIM_SINCE_MS = 1_000;
const SIM_LOCAL_PANES = [
  { ws: 'wa', tab: 'ta1', pane: SIM_ASKING_PANE, workspace: 'alpha', title: 'ask', seat: 'SEAT-A1', command: ['eln'], activityState: 'idle', unread: 0 },
  { ws: 'wa', tab: 'ta2', pane: 'pa2', workspace: 'alpha', title: 'build', seat: 'SEAT-A2', command: ['claude'], activityState: 'working', unread: 2 },
] as const;

/** Deterministic test double, not an implementation of the desktop transport. */
export class SimDesktopFixture {
  readonly root = mkdtempSync(join(tmpdir(), 'sim-desktop-'));
  readonly home = join(this.root, 'home');
  readonly config = join(this.root, 'config');
  readonly env: Record<string, string>;
  private chunks: string[] = [];
  private events: Array<{ type: string; id: string; command?: string; mode?: string }> = [];
  constructor() {
    mkdirSync(this.home); mkdirSync(this.config);
    this.env = { HOME: this.home, XDG_CONFIG_HOME: this.config, ELANOUS_CONFIG_DIR: this.config };
    writeFileSync(join(this.config, 'events.json'), '[]');
  }
  emitBytes(bytes: string): void { this.chunks.push(bytes); }
  approval(id: string, command: string): void {
    this.events.push({ type: 'approval.requested', id, command });
    this.persist();
  }
  approve(id: string): void {
    if (!this.events.some(e => e.type === 'approval.requested' && e.id === id) || this.decided(id)) throw new Error('invalid approval');
    this.events.push({ type: 'approval.approved', id });
    this.persist();
  }
  /** DESKTOP-AGENTS-LIST: a refused approval — same rule as approve (requested, not decided yet). */
  reject(id: string): void {
    if (!this.events.some(e => e.type === 'approval.requested' && e.id === id) || this.decided(id)) throw new Error('invalid approval');
    this.events.push({ type: 'approval.rejected', id });
    this.persist();
  }
  /** DESKTOP-AGENTS-LIST: a stop of one local pane, as the control door would receive it — mode is required (no bypass). */
  stop(pane: string, mode: 'quit' | 'migrate' | 'force'): void {
    if (!SIM_LOCAL_PANES.some(p => p.pane === pane) || this.events.some(e => e.type === 'pane.stopped' && e.id === pane)) throw new Error('invalid stop');
    this.events.push({ type: 'pane.stopped', id: pane, mode });
    this.persist();
  }
  /** DESKTOP-HAND-TAB: the hand ledger's §1d event column of this world (src/kit/hand-ledger events, in memory, append-only). */
  handEvents: HandExecutionEvent[] = [];
  private handClock = 0;
  /** One §1d turn line: turn.started → deltas → terminal receipt (the ledger is the tab's source under test). */
  handTurn(input: { hand: string; sessionId: string; turnId: string; deltas?: number; status?: 'completed' | 'interrupted' | 'cancelled' | 'failed'; disposition?: 'reusable' | 'broken' }): void {
    const at = () => new Date(2026, 11, 2, 12, 0, 0, this.handClock += 10).toISOString();
    const kind = (k: Hand1dEventKind, payload: Record<string, unknown>, seq: number) => this.handEvents.push({ event: 'hand-event', at: at(), seq, hand: input.hand, sessionId: input.sessionId, turnId: input.turnId, kind: k, payload });
    kind('turn.started', {}, 1);
    for (let i = 0; i < (input.deltas ?? 0); i++) kind('message.delta', {}, 2 + i);
    const seq = 2 + (input.deltas ?? 0);
    if (input.status) kind('turn.terminal', { status: input.status, disposition: input.disposition ?? 'reusable' }, seq);
  }
  /** DESKTOP-HAND-TAB: one open request (asking) on the session's active turn — request.opened without its resolved. */
  handRequest(input: { hand: string; sessionId: string; turnId: string; requestId: string; resolved?: boolean }): void {
    const at = () => new Date(2026, 11, 2, 12, 0, 0, this.handClock += 10).toISOString();
    const kind = (k: Hand1dEventKind, payload: Record<string, unknown>, seq: number) => this.handEvents.push({ event: 'hand-event', at: at(), seq, hand: input.hand, sessionId: input.sessionId, turnId: input.turnId, kind: k, payload });
    kind('request.opened', { id: input.requestId }, this.handEvents.length + 1);
    if (input.resolved) kind('request.resolved', { id: input.requestId }, this.handEvents.length + 1);
  }
  private decided(id: string): boolean { return this.events.some(e => (e.type === 'approval.approved' || e.type === 'approval.rejected') && e.id === id); }
  /**
   * DESKTOP-AGENTS-LIST: the federated `els ls` answer of this world (createFederation().list() shape) — host-a local · host-b up ·
   * host-c down. SEAT-A1 asks a person (WAITING_APPROVAL) while an approval is open; a stopped pane reads exited. Pure: no file written.
   */
  federatedList(): string {
    const asking = this.events.some(e => e.type === 'approval.requested' && !this.decided(e.id));
    const stopped = (pane: string) => this.events.some(e => e.type === 'pane.stopped' && e.id === pane);
    const status = (state: string, reason?: string) => ({ state, ...(reason ? { reason } : {}), since: SIM_SINCE_MS, source: 'reported' });
    const panes = SIM_LOCAL_PANES.map(p => {
      const exited = stopped(p.pane);
      const state = exited ? 'exited' : p.activityState;
      return { address: `${SIM_LOCAL_HOST}:${p.ws}/${p.tab}/${p.pane}`, workspace: p.workspace, tab: p.tab, pane: p.pane, title: p.title, cwd: `/sim/seats/${p.seat}`,
        command: p.command, state, activityState: state, seat: p.seat, unreadMail: p.unread ? { count: p.unread } : null,
        status: exited ? status('EXITED') : p.pane === SIM_ASKING_PANE && asking ? status('WAITING_APPROVAL', 'APPROVAL_PENDING') : status(p.activityState === 'working' ? 'WORKING' : 'IDLE'),
        ...(exited ? { kind: 'shell' } : { kind: p.command[0], fgCommand: p.command }), host: SIM_LOCAL_HOST, reach: 'local' };
    });
    const remote = { ws: 'wb', tab: 'tb1', pane: 'pb1', title: 'review', cwd: '/sim/seats/SEAT-B1', state: 'working', workspace: 'beta',
      seat: 'SEAT-B1', kind: 'codex', activityState: 'working', status: status('WORKING'), host: SIM_UP_HOST, reach: 'up', address: `${SIM_UP_HOST}:wb/tb1/pb1` };
    return JSON.stringify({
      hosts: [{ name: SIM_LOCAL_HOST, reach: 'local' }, { name: SIM_UP_HOST, reach: 'up' }, { name: SIM_DOWN_HOST, reach: 'down', reason: 'connect ECONNREFUSED' }],
      workspaces: [{ id: 'wa', name: 'alpha' }], remoteWorkspaces: [],
      tabs: SIM_LOCAL_PANES.map(p => ({ id: p.tab, label: p.title })), panes: [...panes, remote],
    }, null, 2);
  }
  private persist(): void { writeFileSync(join(this.config, 'events.json'), JSON.stringify(this.events)); }
  readEvents(): unknown { return JSON.parse(readFileSync(join(this.config, 'events.json'), 'utf8')); }
  /** The replay cursor prevents duplicate chunks for an attached viewer. */
  async connect(): Promise<SimViewer> {
    const viewer = new SimViewer();
    await this.sync(viewer);
    return viewer;
  }
  async sync(viewer: SimViewer): Promise<void> {
    while (viewer.cursor < this.chunks.length) {
      await viewer.write(this.chunks[viewer.cursor]!);
      viewer.cursor++;
    }
  }
}

export class SimViewer {
  readonly terminal = new Terminal({ cols: 16, rows: 4, allowProposedApi: true });
  cursor = 0;
  write(bytes: string): Promise<void> { return new Promise(resolve => this.terminal.write(bytes, resolve)); }
  dispose(): void { this.terminal.dispose(); }
}
