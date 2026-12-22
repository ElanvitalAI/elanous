// TUI-BUSY-CPU — the shipped TUI over ledgers the size of HQ's, in a turn that only waits for its model. Its own process is timed:
// 12-22 four hand TUIs on two Macs held a core each this way, and dropped to about 1% when the turn ended.
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadTuiIdleCpuPolicy } from '../../../kit/tui-idle-cpu/index.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { TEST_FAKE_LLM_DELAY_MS_ENV, TEST_FAKE_LLM_RESPONSE_ENV } from '../../fake-llm.js';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const WORKERS = 3_346, EVENTS = 60_000, PTYS = 4_151; // minim5, 12-22 13:50 (events there: 274,789)
const SETTLE_MS = 3_000, WATCH_MS = 8_000;

function insert(db: Database, table: string, rows: Iterable<Record<string, string | number | null>>): void {
  db.run('BEGIN');
  let statement: ReturnType<Database['query']> | null = null;
  for (const row of rows) {
    const keys = Object.keys(row);
    statement ??= db.query(`INSERT OR IGNORE INTO ${table} (${keys.join()}) VALUES (${keys.map(() => '?').join()})`);
    statement.run(...Object.values(row));
  }
  db.run('COMMIT');
}

/** The two ledgers a TUI reads for its status rows and its side list. */
function seedLedgers(root: string): void {
  const at = new Date().toISOString(), now = Date.now();
  mkdirSync(join(root, 'nexus'), { recursive: true });
  const path = join(root, 'nexus', 'worker-registry.sqlite');
  const store = new WorkerRegistryStore(path);
  store.registerWorker({ id: 'w0', kind: 'inline-agent', goal: 'seed', parent: 'p0', owner: 'sim' } as Parameters<WorkerRegistryStore['registerWorker']>[0]);
  store.close();
  const workers = new Database(path), seed = workers.query('SELECT * FROM workers').get() as Record<string, string | number | null>;
  insert(workers, 'workers', (function* () { for (let i = 1; i < WORKERS; i++) yield { ...seed, id: `w${i}`, parent: `p${i % 120}`, goal: `goal ${i} `.repeat(8), actual_state: i % 40 ? 'done' : 'working', created_at: at, updated_at: at }; })());
  insert(workers, 'worker_watch', (function* () { for (let i = 0; i < EVENTS; i++) yield { worker_id: `w${i % WORKERS}`, type: 'tool', event_id: `tool:x:Bash:start:${i}`, at, detail: '{"name":"Bash","phase":"start"}' }; })());
  workers.close();
  mkdirSync(join(root, 'pty'), { recursive: true });
  const made = spawnSync(process.execPath, ['-e', `const m = await import(${JSON.stringify(resolve(import.meta.dir, '../../../pty-shell/pty-manifest.ts'))}); m.setPtyManifestDbPathForTesting(${JSON.stringify(join(root, 'pty', 'manifest.db'))}); m.listPtyManifestRows();`], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`manifest schema: ${made.stderr}`);
  const ptys = new Database(join(root, 'pty', 'manifest.db'));
  insert(ptys, 'pty_manifest', (function* () { for (let i = 0; i < PTYS; i++) yield { id: `old-${i}`, kind: 'shell', cmd: 'zsh', owner_pid: 1, instance: 'prod', started_at: now - (PTYS - i) * 1_000, updated_at: now, alive: 0, closed_at: now, workdir: `/w/${i}`, snapshot: 's'.repeat(4_900), frame: 'f'.repeat(1_700), run_id: `run-${i}` }; })());
  ptys.close();
}

/** CPU seconds a process has used: /proc on Linux, `ps` hundredths on macOS. */
function cpuSeconds(pid: number): number {
  if (process.platform === 'linux') {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ');
    return (Number(f[11]) + Number(f[12])) / 100;
  }
  return spawnSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim().split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TUI-WAITING-TURN-CPU',
  title: 'A turn that waits for its model costs little CPU over ledgers the size of HQ’s',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'tui-wait-cpu-')), limit = loadTuiIdleCpuPolicy().busyTurn.maxCpuPercent;
    try {
      seedLedgers(root);
      writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
      let cpu: Promise<number> | null = null;
      const measure = async (): Promise<number> => {
        await Bun.sleep(SETTLE_MS);
        const db = new Database(join(root, 'pty', 'manifest.db'), { readonly: true });
        const pid = (db.query("SELECT owner_pid AS pid FROM pty_manifest WHERE kind='tui' AND alive=1").get() as { pid: number }).pid;
        db.close();
        const before = cpuSeconds(pid), started = performance.now();
        await Bun.sleep(WATCH_MS);
        return (cpuSeconds(pid) - before) / ((performance.now() - started) / 1_000) * 100;
      };
      const receipt = await mockSeatPtySequence({
        executable: process.execPath, args: [resolve(import.meta.dir, '../../../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
        root, rows: 36, cols: 120, env: { ELANOUS_CONFIG_DIR: root, [TEST_FAKE_LLM_RESPONSE_ENV]: 'WAIT-IS-OVER', [TEST_FAKE_LLM_DELAY_MS_ENV]: String(SETTLE_MS + WATCH_MS + 3_000) },
        ready: { label: 'boot', until: 'Ctrl+Q quit' },
        steps: [
          { label: 'side', text: '/side open', until: '↑↓ move', timeoutMs: 30_000 },
          { label: 'turn', text: 'WAIT-FOR-IT', until: 'WAIT-IS-OVER', timeoutMs: 60_000 },
        ],
        onStepInput: (label) => { if (label === 'turn') cpu ??= measure(); },
      });
      const percent = Math.round(await cpu!);
      console.log(`waiting turn: ${percent}% of a core (limit ${limit}%)`);
      ctx.recorder.event('waiting-turn-cpu', { under: percent <= limit, limit, workers: WORKERS, ptys: PTYS, exitCode: receipt.exitCode });
      return percent <= limit ? { ok: true } : simWorldFailure(`a waiting turn used ${percent}% of a core, the limit is ${limit}%`, 'waiting-turn-cpu');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
