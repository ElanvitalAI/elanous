import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('VOICE-KO-DICTATION recognizes Korean locally and sends the edited draft on request', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'voice-ko-dictation-'));
  try {
    const result = await runSimWorlds({
      worldId: 'pwa', only: 'VOICE-KO-DICTATION', engine: 'legacy',
      seed: 1, stateRoot, runId: 'voice-ko-dictation', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    const row = result.scenarios[0]!;
    expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'pwa.voice-ko-dictation.done-when',
      data: { koreanLocalRecognition: true, draft: true, explicitSend: true, explicitCloudFallback: true },
    }));
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 15_000);
