// Observation: private per-attempt receipts. Judgment: fresh scene-5 evidence.
// Recovery: retain failures, release the carrier, and explicitly reschedule busy work.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/office-demo-rehearsal.yaml';

export interface SceneReceipt {
  runId: string;
  head: string;
  scene: number;
  targets: number;
  virtualOffice: boolean;
  universe: 'test' | 'real';
  outcome: 'pass' | 'fail' | 'needs-human';
  receiptHandle: string;
}
export interface OfficeScenePort {
  // Stub port for SKYDIVE-WIN-OFFICE-DEMO-SCENE / OFFICE-FANOUT-JOB.
  // Acquire must atomically reserve the carrier AND its targets across callers.
  acquire(): Promise<null | {
    prepare(attempt: number): Promise<void>;
    run(request: { scene: 5; runId: string; head: string; universe: 'test' | 'real' }): Promise<SceneReceipt>;
    release(): Promise<void>;
  }>;
}
export interface RehearsalInput {
  root: string; // Explicit user/org scope, supplied by the caller's state resolver.
  head: string;
  universe: 'test' | 'real';
  port?: OfficeScenePort;
}
export async function triggerOfficeRehearsal(input: RehearsalInput) {
  if (!/^[a-f0-9]{40}$/.test(input.head) || !['test', 'real'].includes(input.universe))
    throw Error('A commit and explicit universe are required');
  const required = Math.max(3, Math.min(3, Math.trunc(Number(policy.runs)) || 3));
  const targets = Math.max(3, Math.min(3, Math.trunc(Number(policy.targets)) || 3));
  const seriesId = randomUUID();
  const dir = join(input.root, seriesId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const save = (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const rows: { attempt: number; status: string; reason: string; runId?: string; receiptHandle?: string }[] = [];
  save('started.json', { seriesId, scene: 5, head: input.head, universe: input.universe, required });
  let lease: Awaited<ReturnType<OfficeScenePort['acquire']>> = null;
  try {
    if (!input.port) rows.push({ attempt: 0, status: 'blocked', reason: 'needs SKYDIVE-WIN-OFFICE-DEMO-SCENE' });
    else {
      lease = await input.port.acquire();
      if (!lease) rows.push({ attempt: 0, status: 'reschedule', reason: 'carrier-busy' });
      else {
        const handles = new Set<string>();
        for (let attempt = 1; attempt <= required; attempt++) {
          const runId = randomUUID();
          let status = 'fail', reason = 'scene-execution', receiptHandle: string | undefined;
          try {
            await lease.prepare(attempt);
            const receipt = await lease.run({ scene: 5, runId, head: input.head, universe: input.universe });
            if (receipt.runId !== runId || receipt.head !== input.head || receipt.scene !== 5
              || receipt.targets !== targets || receipt.virtualOffice !== true || receipt.universe !== input.universe
              || !/^[a-f0-9-]{36}$/.test(receipt.receiptHandle) || handles.has(receipt.receiptHandle)) reason = 'invalid-evidence';
            else {
              receiptHandle = receipt.receiptHandle;
              handles.add(receiptHandle);
              status = receipt.outcome === 'pass' ? 'pass' : receipt.outcome === 'needs-human' ? 'needs-human' : 'fail';
              reason = status === 'pass' ? 'scene-confirmed' : status === 'needs-human' ? 'needs-human' : 'scene-failed';
            }
          } catch { /* Never persist exception text, device names, or secrets. */ }
          const row = { attempt, runId, status, reason, ...(receiptHandle && { receiptHandle }) };
          save(`attempt-${attempt}.json`, row);
          rows.push(row);
          if (status === 'needs-human') break; // Secure desktop/stop latch must not be retried.
        }
      }
    }
  } catch { rows.push({ attempt: 0, status: 'fail', reason: 'carrier-or-storage' }); }
  finally {
    if (lease) try { await lease.release(); }
    catch { rows.push({ attempt: 0, status: 'needs-human', reason: 'carrier-release' }); }
  }
  const status = rows.length === required && rows.every(row => row.status === 'pass') ? 'pass'
    : rows.some(row => row.status === 'needs-human') ? 'needs-human'
    : rows[0]?.status === 'reschedule' ? 'reschedule' : rows[0]?.status === 'blocked' ? 'blocked' : 'fail';
  const result = { seriesId, scene: 5, head: input.head, universe: input.universe, required, status, rows };
  save('summary.json', result);
  return result;
}
