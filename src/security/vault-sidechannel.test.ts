import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginSecretEntry } from './vault-sidechannel.js';

test('a cancelled action closes the question at once and nothing is entered', async () => {
  const action = new AbortController();
  let closed = false;
  const entry = beginSecretEntry({ signal: action.signal, capture: { state: () => ({ recording: true }) },
    confirm: (_message, signal) => new Promise(() => { signal.addEventListener('abort', () => { closed = true; }); }) });
  action.abort();
  await expect(entry).rejects.toThrow('Secret entry paused');
  expect(closed).toBe(true);
});

test('a screen run counts as a capture from its first frame until it is over; reading a finished run does not', () => {
  // Its own process: other tests may leave a recorder behind.
  const root = mkdtempSync(join(tmpdir(), 'ledger-recorder-'));
  const href = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
  try {
    const run = Bun.spawnSync([process.execPath, '-e', `
      import { beginSecretEntry } from ${href('./vault-sidechannel.ts')};
      import { createScreenLedger } from ${href('../../apps/desktop/src/computer-use-ledger.ts')};
      let asked = 0;
      const enter = async () => { const before = asked; await beginSecretEntry({ confirm: async () => { asked += 1; return true; } }).then(end => end()); return asked - before; };
      const frame = { app: 'Notes', width: 1, height: 1, pixels: new Uint8Array(4), regions: [], capturedAt: Date.now() };
      const said = [];
      const ledger = createScreenLedger({ dir: ${JSON.stringify(root)}, allowedApps: ['Notes'] });
      said.push(await enter());
      ledger.append({ frame, line: 'look', reason: 'test', result: 'done' });
      said.push(await enter());
      ledger.close();
      said.push(await enter());
      createScreenLedger({ dir: ${JSON.stringify(root)} }).runRow();
      said.push(await enter());
      console.log(said.join());
    `], { stdout: 'pipe', stderr: 'pipe' });
    expect(run.stdout.toString().trim() || run.stderr.toString()).toBe('0,1,0,0');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
