import type { ChildProcess } from 'node:child_process';
import type { MinimalPty } from '../../../pty-shell/bun-native-pty.js';

/** Per-run ownership of synthetic relay children and PTYs, including timeout cleanup. */
export class RelaySceneProcesses {
  readonly #children = new Set<ChildProcess>();
  readonly #terminals = new Set<MinimalPty>();
  readonly #abort = new AbortController();
  get signal(): AbortSignal { return this.#abort.signal; }
  child(child: ChildProcess): ChildProcess {
    if (this.signal.aborted) { child.kill('SIGKILL'); throw new Error('relay scene is stopping'); }
    this.#children.add(child);
    child.once('exit', () => this.#children.delete(child));
    return child;
  }
  terminal(terminal: MinimalPty): MinimalPty {
    if (this.signal.aborted) { terminal.kill(); throw new Error('relay scene is stopping'); }
    this.#terminals.add(terminal);
    terminal.onExit(() => this.#terminals.delete(terminal));
    return terminal;
  }
  async close(): Promise<void> {
    if (!this.signal.aborted) this.#abort.abort();
    for (const terminal of this.#terminals) try { terminal.kill(); } catch { /* already stopped */ }
    this.#terminals.clear();
    const children = [...this.#children];
    for (const child of children) try { child.kill('SIGTERM'); } catch { /* already stopped */ }
    const deadline = Date.now() + 1000;
    while (this.#children.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    for (const child of this.#children) try { child.kill('SIGKILL'); } catch { /* already stopped */ }
    const killedDeadline = Date.now() + 1000;
    while (this.#children.size && Date.now() < killedDeadline) await new Promise(resolve => setTimeout(resolve, 25));
    this.#children.clear();
  }
}
