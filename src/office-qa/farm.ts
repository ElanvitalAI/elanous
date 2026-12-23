import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { Glob } from 'bun';
import { winPolicy, type winStore } from '../land-graph/win-real-machine.js';

export type FarmEvent = { kind: 'daily'; day: string } |
  { kind: 'landed'; pr: number; head: string; paths: readonly string[] };
export type Stage = 'installer' | 'onboarding' | 'update';
type MachineInput = Extract<Parameters<ReturnType<typeof winStore>['write']>[0], { result: 'pass' | 'fail' }>;
export type FarmRow = Pick<MachineInput, 'host' | 'result' | 'summary' | 'arch'> & {
  result: 'pass' | 'fail'; reason: string; captures: Partial<Record<Stage, string>>;
  recovery: 'not-needed' | 'reverted' | 'needs-human';
};
export type FarmReceipt = { key: string; event: FarmEvent; build: string | null;
  status: 'pass' | 'fail' | 'skipped'; reason: string; rows: FarmRow[] };
export function farmPolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'office-qa-farm.yaml'), 'utf8'));
  const clamp = (key: string) => {
    if (!Number.isSafeInteger(p[key]) || !Number.isSafeInteger(p.limits?.[key]) || p.limits[key] < 1) {
      throw Error('Invalid farm policy');
    }
    return Math.max(1, Math.min(p[key], p.limits[key]));
  };
  return { count: clamp('clone_count'), maxAge: clamp('snapshot_max_age_ms') };
}
// WIN-VIRTUAL-OFFICE-CLONES / SKYDIVE-REMOTE-WIN-ACT integration port.
// Handles only. Adapters own leases, deadlines, cancellation, and the supervisor stop latch.
// A stage must stop at UAC/secure desktop and return needs-human without attempting input.
export interface FarmPorts {
  now(): number;
  once(key: string, run: () => Promise<FarmReceipt>): Promise<FarmReceipt>;
  build(): Promise<string | null>;
  clones(count: number): Promise<readonly { handle: string; baseAt: number; arch: 'arm64' | 'x86_64' }[]>;
  refresh(handle: string): Promise<number>;
  boot(handle: string): Promise<void>;
  step(handle: string, build: string, stage: Stage): Promise<{
    verdict: 'pass' | 'fail' | 'needs-human'; capture: string;
  }>;
  revert(handle: string): Promise<void>;
  // Atomic durable farm receipt + N judge rows. Skipped receipts MUST NOT satisfy the machine gate.
  commit(receipt: FarmReceipt): Promise<void>;
}
const stages: readonly Stage[] = ['installer', 'onboarding', 'update'];
export function farmScheduler(ports: FarmPorts, policy = farmPolicy()) {
  const gate = winPolicy();
  const include = gate.windows_paths.map(path => new Glob(path));
  const exclude = gate.exclude.map(path => new Glob(path));
  return async (event: FarmEvent): Promise<FarmReceipt | null> => {
    if (event.kind === 'landed' && !event.paths.some(path =>
      include.some(g => g.match(path)) && !exclude.some(g => g.match(path)))) return null;
    if (event.kind === 'daily' ? !/^\d{4}-\d{2}-\d{2}$/.test(event.day) :
      !Number.isSafeInteger(event.pr) || event.pr <= 0 || !/^[a-f0-9]{40}$/.test(event.head)) throw Error('Invalid farm event');
    const key = event.kind === 'daily' ? `daily/${event.day}` : `landed/${event.pr}/${event.head}`;
    return ports.once(key, async () => {
      const receipt: FarmReceipt = { key, event, build: null, status: 'skipped', reason: '', rows: [] };
      const portFailure = async (reason: string) => {
        receipt.status = 'fail';
        receipt.reason = reason;
        await ports.commit(receipt);
        return receipt;
      };
      try { receipt.build = await ports.build(); }
      catch { return portFailure('build-failed'); }
      if (!receipt.build) {
        receipt.reason = 'build-missing';
      } else {
        let clones: Awaited<ReturnType<FarmPorts['clones']>>;
        try { clones = await ports.clones(policy.count); }
        catch { return portFailure('clones-failed'); }
        if (clones.length > policy.count || new Set(clones.map(c => c.handle)).size !== clones.length) {
          throw Error('Invalid clone allocation');
        }
        receipt.rows = await Promise.all(clones.map(async clone => {
          const row: FarmRow = { host: clone.handle, arch: clone.arch, result: 'fail', summary: '0 pass · 1 fail',
            reason: 'snapshot-refresh-failed', captures: {}, recovery: 'not-needed' };
          let passed = 0;
          try {
            const fresh = (at: number) => Number.isFinite(at) && at <= ports.now() && ports.now() - at <= policy.maxAge;
            if (!fresh(clone.baseAt) && !fresh(await ports.refresh(clone.handle))) throw Error('snapshot');
            row.reason = 'boot-failed';
            await ports.boot(clone.handle);
            for (const stage of stages) {
              row.reason = stage + '-failed';
              const result = await ports.step(clone.handle, receipt.build!, stage);
              if (!result.capture) throw Error('capture');
              row.captures[stage] = result.capture;
              if (result.verdict !== 'pass') {
                if (result.verdict === 'needs-human') row.reason = 'needs-human';
                throw Error('stage');
              }
              passed++;
            }
            row.result = 'pass';
            row.reason = 'complete';
          } catch {
            // Never persist remote exception text: it can contain credentials or machine names.
            try { await ports.revert(clone.handle); row.recovery = 'reverted'; }
            catch { row.recovery = 'needs-human'; }
          }
          row.summary = `${passed} pass · ${row.result === 'fail' ? 1 : 0} fail`;
          return row;
        }));
        receipt.status = !clones.length ? 'skipped' : receipt.rows.some(r => r.result === 'fail') ? 'fail' : 'pass';
        receipt.reason = !clones.length ? 'clones-unavailable' : clones.length < policy.count ? 'capacity-reduced' : 'complete';
      }
      await ports.commit(receipt);
      return receipt;
    });
  };
}
