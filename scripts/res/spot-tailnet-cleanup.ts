import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleet } from '../../src/res-graphs/spot-workers.js';
import { liveTailnet, sweepRetiredSpotDevices } from '../../src/res-graphs/tailnet.js';

// HQ-only maintenance. No name-prefix inference, credentials on workers, or untagged-device deletion.
if (import.meta.main) {
  const d = liveDeps();
  const apply = process.argv.slice(2).includes('--apply');
  const dir = join(d.root, 'spot-workers');
  mkdirSync(dir, { recursive: true });
  const record = (row: object) => appendFileSync(join(dir, 'events.jsonl'), JSON.stringify({
    ts: new Date().toISOString(), kind: 'tailnet-cleanup', ...row,
  }) + '\n');
  try {
    const result = await sweepRetiredSpotDevices(await liveTailnet(), loadFleet(d.root).workers,
      d.policy.providers.tailnetTag, apply);
    record(result);
    console.log(JSON.stringify(result));
  } catch (error) {
    record({ apply, error: String(error) });
    throw error;
  }
}
