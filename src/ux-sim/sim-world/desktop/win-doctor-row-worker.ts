import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machine, cli } from './win-doctor-fix-row-isolation.js';

self.onmessage = async ({ data }: MessageEvent<{ root: string; seed: number; signal: SharedArrayBuffer }>) => {
  const signal = new Int32Array(data.signal);
  const m = machine(data.root, data.seed, stage => {
    writeFileSync(join(stage, 'active.bin'), 'active');
    self.postMessage({ kind: 'staged', stage });
    // Bound a failed handshake below the scene runner's 150-second limit.
    Atomics.wait(signal, 0, 0, 120_000);
  });
  m.state.lock = false;
  const result = await cli(m);
  self.postMessage({ kind: 'finished', code: result.code });
};
