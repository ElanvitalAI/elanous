import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';

/** Deterministic test double, not an implementation of the desktop transport. */
export class SimDesktopFixture {
  readonly root = mkdtempSync(join(tmpdir(), 'sim-desktop-'));
  readonly home = join(this.root, 'home');
  readonly config = join(this.root, 'config');
  readonly env: Record<string, string>;
  private chunks: string[] = [];
  private events: Array<{ type: string; id: string; command?: string }> = [];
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
    if (!this.events.some(e => e.type === 'approval.requested' && e.id === id) ||
        this.events.some(e => e.type === 'approval.approved' && e.id === id)) throw new Error('invalid approval');
    this.events.push({ type: 'approval.approved', id });
    this.persist();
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
