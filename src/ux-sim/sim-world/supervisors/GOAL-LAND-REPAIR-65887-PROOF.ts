import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import { connectHolderElsPty, type HolderMeta } from '../../../els/holder.js';
import { HOLDER_CONNECTION_LOST_REASON } from '../../../els/space.js';
import type { SimWorldScenario } from '../types.js';

class Wire extends EventEmitter {
  destroyed = false;
  sent: string[] = [];
  write(line: string): boolean {
    this.sent.push(JSON.parse(line).op);
    return true;
  }
  destroy(): this {
    this.destroyed = true;
    this.emit('close');
    return this;
  }
  receive(message: object): void {
    this.emit('data', Buffer.from(`${JSON.stringify(message)}\n`));
  }
}

const META: HolderMeta = {
  paneId: 'pane',
  ptyId: 'generation',
  pid: 42,
  cwd: '/',
  command: ['fake'],
  title: 'fake',
  socketPath: '/fake',
  startedAt: 0,
  cols: 80,
  rows: 24,
  generationNonce: 'expected-nonce',
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65887-PROOF',
  title: 'Unverified early exit stays rejected while pong-verified early exit is preserved',
  async run({ recorder }) {
    // 1. Mismatched generation nonce after early exit must not expose screen or exit code.
    {
      const wire = new Wire();
      const pty = connectHolderElsPty('/fake', 'pane', META, () => undefined, (() => wire as unknown as Socket) as never, 'expected-nonce');
      wire.emit('connect');
      wire.receive({ type: 'exit', paneId: 'pane', exitCode: 0, screen: 'unverified-early-exit' });
      wire.receive({ type: 'pong', paneId: 'pane', ptyId: 'generation', pid: 42, generationNonce: 'wrong-nonce' });
      assert.equal(pty.isAlive(), false);
      assert.deepEqual(pty.exitInfo?.(), { code: null, reason: HOLDER_CONNECTION_LOST_REASON });
      await assert.rejects(() => pty.renderScreen(), /pane is not running/);
      pty.detach?.();
    }

    // 2. Socket close before pong after early exit must not expose unverified screen or exit code.
    {
      const wire = new Wire();
      const pty = connectHolderElsPty('/fake', 'pane', META, () => undefined, (() => wire as unknown as Socket) as never, 'expected-nonce');
      wire.emit('connect');
      wire.receive({ type: 'exit', paneId: 'pane', exitCode: 3, screen: 'unverified-close-exit' });
      wire.destroy();
      assert.equal(pty.isAlive(), false);
      assert.deepEqual(pty.exitInfo?.(), { code: null, reason: HOLDER_CONNECTION_LOST_REASON });
      await assert.rejects(() => pty.renderScreen(), /pane is not running/);
      pty.detach?.();
    }

    // 3. Matching pong after pre-pong output and early exit delivers output, exit code, and final screen.
    {
      const wire = new Wire();
      const pty = connectHolderElsPty('/fake', 'pane', META, () => undefined, (() => wire as unknown as Socket) as never, 'expected-nonce');
      const outputs: string[] = [];
      let exits = 0;
      pty.onOutput?.((chunk) => { outputs.push(chunk); });
      pty.onExit(() => { exits++; });
      wire.emit('connect');
      wire.receive({ type: 'output', paneId: 'pane', chunk: 'pre-pong ' });
      wire.receive({ type: 'exit', paneId: 'pane', exitCode: 7, screen: 'verified-final-screen' });
      wire.receive({ type: 'pong', paneId: 'pane', ptyId: 'generation', pid: 42, generationNonce: 'expected-nonce' });
      assert.equal(exits, 1);
      assert.deepEqual(outputs, ['pre-pong ']);
      assert.equal(pty.isAlive(), false);
      assert.deepEqual(pty.exitInfo?.(), { code: 7, reason: 'exit 7' });
      assert.equal(await pty.renderScreen(), 'verified-final-screen');
      pty.detach?.();
    }

    // 4. A command that ends at once: the wire closes before the pong, and the exit names this generation. Its code and last screen are shown.
    {
      const wire = new Wire();
      const pty = connectHolderElsPty('/fake', 'pane', META, () => undefined, (() => wire as unknown as Socket) as never, 'expected-nonce');
      wire.emit('connect');
      wire.receive({ type: 'exit', paneId: 'pane', exitCode: 3, screen: 'no such file', generationNonce: 'expected-nonce' });
      wire.destroy();
      assert.deepEqual(pty.exitInfo?.(), { code: 3, reason: 'exit 3' });
      assert.equal(await pty.renderScreen(), 'no such file');
      pty.detach?.();
    }
    // 5. An exit of another generation, and one that a pong of another generation follows, stay unknown.
    for (const [exitNonce, pongNonce] of [['other-nonce', null], ['expected-nonce', 'other-nonce']] as const) {
      const wire = new Wire();
      const pty = connectHolderElsPty('/fake', 'pane', META, () => undefined, (() => wire as unknown as Socket) as never, 'expected-nonce');
      wire.emit('connect');
      wire.receive({ type: 'exit', paneId: 'pane', exitCode: 0, screen: 'somebody else', generationNonce: exitNonce });
      if (pongNonce) wire.receive({ type: 'pong', paneId: 'pane', ptyId: 'generation', pid: 42, generationNonce: pongNonce }); else wire.destroy();
      assert.deepEqual(pty.exitInfo?.(), { code: null, reason: HOLDER_CONNECTION_LOST_REASON });
      await assert.rejects(() => pty.renderScreen(), /pane is not running/);
      pty.detach?.();
    }
    recorder.event('holder-early-exit-guard', { mismatchedRejected: true, closedRejected: true, verifiedPreserved: true, endedAtOnceShown: true });
    return { ok: true };
  },
}];
