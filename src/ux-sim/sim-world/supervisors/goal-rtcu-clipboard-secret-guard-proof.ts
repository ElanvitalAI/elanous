import assert from 'node:assert/strict';
import { writeClipboardDetailed, type ClipboardWriteTransports } from '../../../clipboard/index.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic clipboard receivers at the real routing entry. No OS clipboard or terminal is touched.
// E2–E7: proc-lifecycle/setsid, double-fork, sync-busy, reaper, windows, inherited-fd: n/a;
// this change refuses text before transport dispatch and introduces no process lifecycle.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-CLIPBOARD-SECRET-GUARD-PROOF',
  title: 'Secrets cannot reach clipboard tools, terminal escapes or fallback files',
  async run(ctx) {
    const keys = ['ELANOUS_CLIPBOARD_MODE', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY'] as const;
    const saved = keys.map(key => process.env[key]);
    const calls: string[] = [];
    const transports: ClipboardWriteTransports = {
      local: async () => { calls.push('local'); return true; },
      osc52: () => { calls.push('osc52'); return true; },
      file: async () => { calls.push('file'); return 'synthetic-clipboard-file'; },
    };
    const secrets = [
      'sk-proj-syntheticClipboardSecret123',
      'password=synthetic-private-value',
      'Authorization: Bearer syntheticCredential123',
      '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----',
      'Notes\napi_key=synthetic-private-value\nEnd',
      'x'.repeat(80_000) + '\npassword=synthetic-private-value',
    ];
    let blocked = 0;
    try {
      for (const key of keys) delete process.env[key];
      for (const remote of [false, true]) {
        if (remote) process.env.SSH_TTY = 'synthetic-remote-tty';
        for (const mode of ['auto', 'local', 'osc52', 'file', 'off']) {
          process.env.ELANOUS_CLIPBOARD_MODE = mode;
          for (const text of secrets) {
            const result = await writeClipboardDetailed(text, transports);
            assert.equal(result.ok, false, 'secret clipboard write must be refused');
            assert.equal(result.via, 'none');
            assert.equal(result.path, undefined);
            assert.equal(result.note, 'Clipboard blocked: possible secret. Remove secrets and retry.');
            assert.equal(calls.length, 0, 'secret reached a clipboard transport');
            blocked++;
          }
        }
      }
      delete process.env.SSH_TTY;
      for (const [mode, expected] of [['auto', 'local'], ['local', 'local'], ['osc52', 'osc52'], ['file', 'file']] as const) {
        process.env.ELANOUS_CLIPBOARD_MODE = mode;
        const result = await writeClipboardDetailed('Meeting notes: release ready.', transports);
        assert.equal(result.ok, true);
        assert.equal(result.via, expected);
        assert.equal(calls.pop(), expected);
      }
      process.env.ELANOUS_CLIPBOARD_MODE = 'auto';
      process.env.SSH_TTY = 'synthetic-remote-tty';
      assert.equal((await writeClipboardDetailed('Public notes', transports)).via, 'osc52');
      assert.equal(calls.pop(), 'osc52');
      const fallback = { ...transports, osc52: () => { calls.push('osc52'); return false; } };
      assert.equal((await writeClipboardDetailed('Public notes', fallback)).via, 'file');
      assert.deepEqual(calls.splice(0), ['osc52', 'file']);
      process.env.ELANOUS_CLIPBOARD_MODE = 'off';
      assert.equal((await writeClipboardDetailed('Public notes', transports)).ok, false);
      assert.equal(calls.length, 0);
      ctx.recorder.event('clipboard.secret-blocked', { blocked, secretTransportCalls: 0 });
      return { ok: true };
    } finally {
      keys.forEach((key, index) => {
        if (saved[index] === undefined) delete process.env[key];
        else process.env[key] = saved[index];
      });
    }
  },
}];
