import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { deviceAsks } from '../requirement-judge/live-proof.js';
import { recordEligible, recordPathsEligible } from '../requirement-judge/record-eligibility.js';
import { runLockedTick } from '../tick-lock/locked-tick.js';
import { writeTickRecord } from '../tick-clock/progress.js';
import { assessRow, type Measurement } from './assessment.js';
import type { Proposal, MeasurementResult } from './measure.js';
import { isUndoProductPath } from './product-path.js';
import { refreshUndoPatch } from './refresh-patch.js';
import { sealedOnly } from './seal.js';
import { currentHashes, readUndoStore, rowTextHash, type RowParts } from './store.js';

export type RemeasureCell = { cell: CellIn; facts: readonly PrFacts[] };
export type RemeasureWanted = { main: string; version?: string; cells: readonly RemeasureCell[] };
export type RemeasureReport = { at: string; foundStale: number; measured: number; red: number; green: number; noLongerFits: number; noServer: number; seconds: number; error?: string };
type Attempt = { cell: string; row: string; main: string; scene: string; rowHash: string; takeoutsHash: string; outcome: string; at: number };
type Candidate = { row: RowParts; text: string; records: Measurement[]; missing: number; evidence: string; key: Pick<Attempt, 'cell' | 'row' | 'main' | 'scene' | 'rowHash' | 'takeoutsHash'> };
export type RemeasurePorts = { hosts: () => readonly string[]; measure?: (proposal: Proposal, host: string, evidence: string, timeoutMs: number) => MeasurementResult[] | Promise<MeasurementResult[]>; now?: () => number; undoRoot?: () => string };
const lines = <T>(file: string): T[] => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s) as T); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; } };
const append = (file: string, row: unknown) => appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 });
const equal = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => Object.keys(a).length > 0 && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => a[k] === b[k]);

/** A shipped CLI child owns each blocking remote call. */
function remoteOnWorker(input: { repo: string; stateRoot: string; proposal: Proposal; host: string; evidence: string; timeoutMs: number }): Promise<MeasurementResult[]> {
  const dir = mkdtempSync(join(tmpdir(), 'undo-remote-'));
  const file = join(dir, 'request.json');
  writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '';
    const child = spawnElanous(['sim', 'undo-remote', file], { stateDir: input.stateRoot, cwd: input.repo, timeout: input.timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', chunk => { stdout += String(chunk); });
    child.stderr!.on('data', chunk => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', code => {
      try {
        if (code !== 0) throw new Error(`remote child failed: ${stderr}`);
        const line = stdout.split('\n').find(value => value.startsWith('UNDO_REMOTE '));
        if (!line) throw new Error('remote child returned no result');
        resolve(JSON.parse(line.slice('UNDO_REMOTE '.length)) as MeasurementResult[]);
      } catch (e) { reject(e); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    });
  });
}

/** The judge starts this outside its round. A persistent attempt is claimed only after a server is available. */
export async function remeasureStale(stateRoot: string, repo: string, wanted: RemeasureWanted, limits: { parts: number; servers: number; timeoutMs: number }, ports: RemeasurePorts) {
  const home = join(stateRoot, 'loop-agents', 'judge-butler', 'undo-remeasure');
  return runLockedTick<RemeasureReport>(home, async () => {
    const clock = ports.now ?? Date.now, started = clock();
    const report: RemeasureReport = { at: new Date(started).toISOString(), foundStale: 0, measured: 0, red: 0, green: 0, noLongerFits: 0, noServer: 0, seconds: 0 };
    const attemptsFile = join(home, 'attempts.jsonl');
    const runFile = join(home, 'runs', `${randomUUID()}.json`);
    const active = new Map<string, Promise<void>>();
    const publish = () => { report.seconds = (clock() - started) / 1000; writeTickRecord(runFile, report); writeTickRecord(join(home, 'last-tick.json'), report); }; // unit conversion
    try {
      mkdirSync(join(home, 'runs'), { recursive: true });
      publish();
      if (!(limits.parts > 0 && limits.servers > 0 && limits.timeoutMs > 0)) throw new Error('invalid remeasurement policy');
      const root = ports.undoRoot?.() ?? stateRoot;
      const store = readUndoStore(root), records = sealedOnly(root, store.records).records, attempts = lines<Attempt>(attemptsFile);
      const latest = new Map<string, RowParts>();
      for (const row of store.rows) latest.set(JSON.stringify([row.cell, row.row]), row);
      const candidates: Candidate[] = [];
      for (const { cell, facts } of wanted.cells) {
        const c = cell.contract;
        if (cell.status !== 'yellow' || !c || !recordEligible(cell, c, facts) || deviceAsks(cell).length || (c.live_proof && c.live_proof !== 'none') || [...c.core, ...c.edges, ...(c.universe ?? [])].some(r => r.proof.kind === 'device')) continue;
        const descriptions = [...c.core.map(r => ({ id: r.id, texts: [r.claim] })), ...c.edges.map(r => ({ id: r.id, texts: [r.case] })), ...(c.universe ?? []).map(r => ({ id: r.id, texts: [`${r.universe}: ${r.event}`, r.event] }))];
        const rows = [...latest.values()].filter(row => row.cell === cell.id);
        const missing = descriptions.filter(description => !rows.some(row => row.row === description.id)).length + rows.reduce((n, row) => n + row.parts.filter(part => !records.some(r => r.cell === row.cell && r.row === row.row && r.rowHash === row.textHash && r.scene === row.scene && r.part === part.text && r.without === 'red')).length, 0);
        for (const row of rows) {
          const text = descriptions.find(d => d.id === row.row)?.texts.find(t => rowTextHash(t) === row.textHash);
          if (!text || !row.parts.length) continue;
          const matching = records.filter(r => r.cell === row.cell && r.row === row.row && r.rowHash === row.textHash && r.scene === row.scene);
          const originals = row.parts.map(p => [...matching].reverse().find(r => r.part === p.text && r.without === 'red'));
          if (originals.some(r => !r) || originals.some(r => !Object.keys(r!.productFiles).length || !recordPathsEligible(Object.keys(r!.productFiles)) || Object.keys(r!.productFiles).some(p => !isUndoProductPath(p)))) continue;
          const red = originals as Measurement[];
          const key = { cell: row.cell, row: row.row, main: wanted.main, scene: row.scene, rowHash: row.textHash,
            takeoutsHash: createHash('sha256').update(JSON.stringify(row.parts.map((part, i) => [part, red[i]!.patch]))).digest('hex') };
          const previous = attempts.filter(a => Object.entries(key).every(([k, v]) => a[k as keyof Attempt] === v));
          const failed = previous.filter(a => a.outcome === 'failed');
          if (previous.some(a => a.outcome !== 'failed') || failed.length >= 3 || (failed.length && clock() < failed[failed.length - 1]!.at + 1000 * 2 ** (failed.length - 1))) continue;
          let current: ReturnType<typeof currentHashes>[];
          try { current = red.map(r => currentHashes(repo, wanted.main, row.scene, Object.keys(r.productFiles))); } catch { continue; }
          const descriptor = { cell: row.cell, id: row.row, textHash: row.textHash, scene: row.scene, parts: row.parts };
          if (assessRow(descriptor, r => { try { return currentHashes(repo, wanted.main, row.scene, Object.keys(r.productFiles)); } catch { return null; } }, red).proven) continue;
          // A green measurement is a settled answer until its scene or product content changes.
          if (row.parts.some((part, i) => matching.some(r => r.part === part.text && r.without === 'green' && equal(r.sceneFiles, current[i]!.sceneFiles) && equal(r.productFiles, current[i]!.productFiles)))) continue;
          if (!red.some((r, i) => !equal(r.sceneFiles, current[i]!.sceneFiles) || !equal(r.productFiles, current[i]!.productFiles))) continue;
          candidates.push({ row, text, records: red, missing, evidence: cell.evidence ?? '', key });
        }
      }
      candidates.sort((a, b) => a.missing - b.missing || a.row.cell.localeCompare(b.row.cell) || a.row.row.localeCompare(b.row.row));
      report.foundStale = candidates.length;
      publish();
      const hosts = [...new Set(ports.hosts())];
      let parts = 0;
      for (const candidate of candidates) {
        if (clock() - started >= limits.timeoutMs) break;
        if (parts > 0 && parts + candidate.row.parts.length > limits.parts) continue;
        const { row, records: originals } = candidate;
        const patches = originals.map(r => refreshUndoPatch(repo, wanted.main, r.patch));
        if (patches.some(p => !p)) {
          append(attemptsFile, { ...candidate.key, outcome: 'take-out no longer fits', at: clock() } satisfies Attempt);
          report.noLongerFits++; publish(); continue;
        }
        const eligible = hosts.filter(h => originals.every(r => r.server !== h));
        if (!eligible.length) { report.noServer++; publish(); continue; }
        while ((active.size >= Math.floor(limits.servers) || eligible.every(h => active.has(h))) && active.size && clock() - started < limits.timeoutMs) await Promise.race(active.values());
        if (clock() - started >= limits.timeoutMs) break;
        const host = eligible.find(h => !active.has(h));
        if (!host) continue;
        const proposal: Proposal = { cell: row.cell, row: row.row, text: candidate.text, scene: row.scene,
          parts: row.parts.map((part, i) => ({ ...part, patch: patches[i]! })) };
        parts += row.parts.length;
        const timeout = Math.max(0, limits.timeoutMs - (clock() - started));
        const task = Promise.resolve().then(() => ports.measure ? ports.measure(proposal, host, candidate.evidence, timeout)
          : remoteOnWorker({ repo, stateRoot, proposal, host, evidence: candidate.evidence, timeoutMs: timeout }))
          .then(results => {
            if (results.length !== row.parts.length || results.some(r => !r?.record || (r.record.without !== 'red' && r.record.without !== 'green'))) throw new Error('incomplete remote measurement');
            append(attemptsFile, { ...candidate.key, outcome: 'attempted', at: clock() } satisfies Attempt);
            report.measured += results.filter(r => r.record.without !== 'not measured').length;
            report.red += results.filter(r => r.record.without === 'red').length;
            report.green += results.filter(r => r.record.without === 'green').length;
          }).catch(e => { append(attemptsFile, { ...candidate.key, outcome: 'failed', at: clock() } satisfies Attempt); report.error = String(e); })
          .finally(() => { active.delete(host); publish(); });
        active.set(host, task);
      }
      await Promise.all(active.values());
    } catch (e) { report.error = String(e); }
    finally { await Promise.allSettled(active.values()); publish(); append(join(home, 'runs.jsonl'), report); }
    return report;
  });
}
