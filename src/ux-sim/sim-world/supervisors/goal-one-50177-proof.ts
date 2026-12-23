import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket } from 'node:net';
import { createElsCore } from '../../../els/core.js';
import { connectHolderElsPty, startHolder, type Holder } from '../../../els/holder.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getPty } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

const pause = () => new Promise<void>(resolve => setTimeout(resolve, 10));
async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error(`Timed out: ${label}`); await pause(); }
}

class Wire extends EventEmitter {
  destroyed = false;
  write(_line: string): boolean { return true; }
  destroy(): this { this.destroyed = true; this.emit('close'); return this; }
  receive(value: object): void { this.emit('data', Buffer.from(`${JSON.stringify(value)}\n`)); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-50177-PROOF',
  title: 'Holder snapshot preserves failed worker outcome',
  async run({ universeRoot, recorder }) {
    // Unix socket paths have a short kernel limit, even when the isolated TMPDIR is long.
    const root = mkdtempSync(join(tmpdir().length > 35 ? '/tmp' : tmpdir(), 'els-proof-'));
    const store = new WorkerRegistryStore(join(universeRoot, 'workers.sqlite'));
    let journal = emptyJournal();
    const reporter = createLiveElsWorkerReporter(store, { journalPaneIds: () => new Set(journal.panes.map(p => p.id)) });
    let holderPromise: Promise<Holder> | undefined;
    let holder: Holder | undefined;
    let release = () => {};
    try {
      const core = createElsCore({ load: () => journal, save: next => { journal = next; }, workerReporter: reporter,
        spawn: (_command, cwd, title, env) => {
          const paneId = env!.ELANOUS_ELS_PANE!;
          holderPromise = startHolder({ stateRoot: root, paneId, cwd, title, command: ['/bin/sh'], exitGraceMs: 10000 });
          return connectHolderElsPty(root, paneId, undefined);
        } });
      core.start();
      assert.equal(core.newPane({ ws: 'proof', cwd: root, title: 'worker', command: ['/bin/sh'] }).exitCode, 0);
      holder = await holderPromise!;
      const pane = journal.panes[0]!;
      const pty = getPty(holder.meta.ptyId)!;
      assert.ok(pty);
      assert.equal((await core.read(pane.id)).exitCode, 0); // handshake before the child exits
      const render = pty.renderScreen.bind(pty);
      let held = false;
      const gate = new Promise<void>(resolve => { release = resolve; });
      pty.renderScreen = async options => {
        if (!pty.isAlive() && !held) { held = true; await gate; }
        return render(options);
      };
      pty.write('printf "failure-marker\\n"; exit 7\r');
      await until(() => !pty.isAlive() && held, 'exit screen held');
      const read = await core.read(pane.id);
      assert.equal(read.exitCode, 0);
      const observed = store.getWorker(`worker-${pane.id}`)?.actualState;
      assert.equal(observed, 'failed', `snapshot worker state: ${observed}; expected failed`);
      assert.equal(journal.panes[0]!.exitCode, 7);
      await until(() => journal.panes[0]!.scrollback.includes('failure-marker'), 'final screen');
      release();
      await pause();
      assert.equal(store.eventsSince(0).filter(e => e.workerId === `worker-${pane.id}` && e.toState === 'failed').length, 1);
      assert.equal(store.getWorker(`worker-${pane.id}`)?.actualState, 'failed');

      // Signal report and lost transport use the same real ELS receiver and ledger, with only the network faked.
      for (const kind of ['signal', 'lost'] as const) {
        const wire = new Wire();
        const other = createElsCore({ load: () => journal, save: next => { journal = next; }, workerReporter: reporter,
          spawn: (_command, _cwd, _title, env) => connectHolderElsPty(root, env!.ELANOUS_ELS_PANE!, undefined, () => undefined,
            (() => wire as unknown as Socket) as never) });
        assert.equal(other.newPane({ ws: 'proof', cwd: root, title: kind, command: ['/bin/sh'] }).exitCode, 0);
        const id = journal.panes.at(-1)!.id;
        wire.emit('connect');
        wire.receive({ type: 'pong', paneId: id, ptyId: 'generation', pid: 42 });
        if (kind === 'signal') wire.receive({ type: 'exit', paneId: id, exitCode: null, screen: 'signal-screen' });
        else wire.destroy();
        assert.equal(store.getWorker(`worker-${id}`)?.actualState, kind === 'signal' ? 'failed' : 'working');
        assert.equal(store.eventsSince(0).filter(e => e.workerId === `worker-${id}` && e.toState === 'failed').length, kind === 'signal' ? 1 : 0);
      }
      recorder.event('holder-outcomes', { snapshot: 'failed', signal: 'failed', lost: 'working', writes: 1 });
      return { ok: true };
    } finally {
      release();
      if (holder) await holder.close();
      store.close();
    }
  },
}];
