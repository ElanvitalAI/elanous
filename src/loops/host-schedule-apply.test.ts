// HOST-SCHEDULE-RUN-RECIPE ⊕ HOST-SCHEDULE-APPLY (내부 문서 `HOST-SCHEDULE-INTERNAL` §4 · §8).
// Expectations are independent literals (rule 11): counts, crons, ids and texts are written out, not derived from the code.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { detectorOwnerRefusal, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, retireTrigger } from './trigger-registry.js';
import { verifyHostScheduleFailure } from '../ux-sim/sim-world/loop/host-schedule-fail-visible.js';
import { ownerAgentsDir } from './trigger-cli.js';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy, migrateCrontabToTriggers, neutralizeLine } from './host-schedule-migrate.js';
import { expandRunTemplate, parseRunInput, runCommandLine } from './host-schedule-run.js';
import { runGraph } from '../graph-runner/runner.js';

const REPO = resolve(import.meta.dir, '../..');
const FIXTURE = readFileSync(join(import.meta.dir, '__fixtures__', 'crontab-hq-1201.txt'), 'utf8');
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'host-schedule-apply-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

const yamls = (d: string) => readdirSync(d).filter(f => f.endsWith('.yaml') && f !== 'recipes.yaml').sort();

// HOST-SCHEDULE-APPLY (12-01 decision): the generated trigger YAMLs copy a real crontab (real hosts · real paths), so they are
// never committed — `--apply` writes the repo ⊕ ops share into the ops trigger folder. These tests apply the anonymised
// fixture into a temp folder and check the result against literals.
const applyFixture = (into: string) => migrateCrontabToTriggers({ crontab: FIXTURE, dirs: { repo: into, ops: into }, home: '/home/op' });

describe('HOST-SCHEDULE-APPLY — --apply of the anonymised 12-01 crontab into one temp ops folder (home /home/op)', () => {
  test('68 trigger YAMLs ⊕ one recipes.yaml · scope hq 63 · host 5 · every one passes the register door', () => {
    const ops = join(dir, 'ops');
    const report = applyFixture(ops);
    expect(report.written).toHaveLength(68);
    expect(report.summary).toEqual({ lines: 74, outside: 1, host: 5, hq: 63, retire: 5, repo: 36, ops: 32 }); // 출처: 내부 문서 `HOST-SCHEDULE-INTERNAL` (12-01 crontab 74 lines)
    const files = yamls(ops);
    expect(files).toHaveLength(68);
    expect(readdirSync(ops).filter(f => f === 'recipes.yaml')).toEqual(['recipes.yaml']);
    expect(readFileSync(join(ops, 'recipes.yaml'), 'utf8')).toContain('host-schedule-run:');
    const scopes: Record<string, number> = {};
    for (const f of files) {
      const decl = readTriggerDecl(join(ops, f), REPO);
      expect(decl.owner).toBe('GUARDIAN'); // OP-SENDERS-REROUTE: guardian supervises and owns moved crontab lines
      expect(decl.supervisor).toBe('guardian');
      expect(detectorOwnerRefusal(decl, ownerAgentsDir(REPO, join(ops, f)))).toBeNull();
      expect(decl.maxAttempts).toBe(1);
      expect(decl.goalDeadlineMin).toBe(65);
      expect(decl.goal).toEqual({ kind: 'file-mtime', path: `{stateRoot}/loops/host-schedule/${decl.graphId}.stamp` });
      scopes[decl.scope ?? 'hq'] = (scopes[decl.scope ?? 'hq'] ?? 0) + 1;
      const text = readFileSync(join(ops, f), 'utf8');
      expect(text).not.toContain('/Users/');
      expect(text).not.toContain('/home/op');
      expect(parseYaml(text).nodes[0].recipe).toBe('cmd:host-schedule-run');
    }
    expect(scopes).toEqual({ hq: 63, host: 5 });
    // every generated trigger keeps the five cron fields of its own fixture line, character for character
    const lines = FIXTURE.split('\n');
    for (const row of report.rows.filter(r => r.graphId)) {
      expect(row.cron).toBe(lines[row.line - 1]!.trim().split(/\s+/).slice(0, 5).join(' '));
      expect(parseYaml(readFileSync(join(ops, `${row.graphId}.yaml`), 'utf8')).loop.trigger.cron).toBe(row.cron);
    }
  });

  test('ids and original cron expressions (spot literals)', () => {
    const ops = join(dir, 'ops');
    applyFixture(ops);
    const cronOf = (file: string) => {
      const d = readTriggerDecl(join(ops, file), REPO);
      return [d.cron, d.timeZone ?? null, d.scope ?? 'hq'];
    };
    expect(cronOf('cron-harness-queue-tick-1435.yaml')).toEqual(['*/2 * * * *', null, 'hq']);
    expect(cronOf('cron-ops-health-check-436d.yaml')).toEqual(['*/10 8-23 * * *', null, 'hq']);
    expect(cronOf('cron-hq-heartbeat-1d22.yaml')).toEqual(['*/10 * * * *', null, 'host']);
    expect(cronOf('cron-loop-guardian-deadman-f79f.yaml')).toEqual(['* * * * *', 'Asia/Seoul', 'host']);
    expect(cronOf('cron-dart-disclosure-alert-5ded.yaml')).toEqual(['*/30 7-19 * * 1-5', 'Asia/Seoul', 'hq']);
    expect(cronOf('cron-weekly-alpha-1a2a.yaml')).toEqual(['30 20 * * 0', 'Asia/Seoul', 'hq']);
    expect(cronOf('cron-mirror-freshness-watch-1429.yaml')).toEqual(['2-59/5 * * * *', 'Asia/Seoul', 'hq']);
    expect(cronOf('cron-elanous-hostb-mirror-push-b812.yaml')).toEqual(['*/5 * * * *', 'Asia/Seoul', 'hq']);
    expect(cronOf('cron-publish-internal-dist-64a6.yaml')).toEqual(['50 4 * * *', null, 'hq']);
  });

  test('nothing generated is committed: the repo has no graphs/triggers/host-schedule folder', () => {
    expect(existsSync(join(REPO, 'graphs', 'triggers', 'host-schedule'))).toBe(false);
  });

  test('host-neutral payloads: install path → {runtimeRoot} · home → {home} · policy folders = the ops trigger folder', () => {
    expect(neutralizeLine(`*/2 * * * * cd /home/op/.local/share/elanous/current/node_modules/elanous && /home/op/.bun/bin/bun x.ts --config-dir /home/op/.elanous`, '/home/op'))
      .toBe('*/2 * * * * cd {runtimeRoot} && {home}/.bun/bin/bun x.ts --config-dir {home}/.elanous');
    expect(neutralizeLine(`0 1 * * * cd /home/op && /home/opx/a.sh`, '/home/op')).toBe('0 1 * * * cd {home} && /home/opx/a.sh');
    const policy = loadHostSchedulePolicy(REPO);
    expect(policy.run).toEqual({ timeoutSec: 3600, goalDeadlineMin: 65, maxAttempts: 1 });
    expect(policy.folders.repo).toBe('{seatState}/OPS/triggers');
    expect(policy.folders.ops).toBe('{seatState}/OPS/triggers');
  });
});

test('rollback one line: retire a moved trigger (no legacy path) — idempotent · unknown id refused', () => {
  const ops = join(dir, 'ops');
  applyFixture(ops);
  const db = openTriggerRegistry(join(dir, 'reg'));
  try {
    const decl = readTriggerDecl(join(ops, 'cron-weekly-alpha-1a2a.yaml'), REPO);
    registerTrigger(db, decl);
    expect(listTriggers(db).find(r => r.graphId === decl.graphId)?.stage).toBe('live');
    expect(retireTrigger(db, decl.graphId)).toEqual({ graphId: decl.graphId, was: 'live', stage: 'retired' });
    expect(retireTrigger(db, decl.graphId)).toEqual({ graphId: decl.graphId, was: 'retired', stage: 'retired' });
    expect(() => retireTrigger(db, 'cron-nope-0000')).toThrow('trigger not registered: cron-nope-0000');
  } finally { db.close(); }
});

describe('HOST-SCHEDULE-RUN-RECIPE — cmd:host-schedule-run', () => {
  test('input contract and templates', () => {
    expect(() => parseRunInput({})).toThrow('input.command must be a non-empty string');
    expect(() => parseRunInput({ command: 'true', timeout_sec: 0 })).toThrow('input.timeout_sec must be positive seconds');
    expect(() => parseRunInput({ command: 'true', env: { A: 1 } })).toThrow('input.env must map names to strings');
    expect(parseRunInput({ command: 'true' })).toEqual({ command: 'true', timeoutSec: 3600 });
    expect(expandRunTemplate('cd {runtimeRoot} && {home}/b {stateRoot}/s {seatState}/x', { home: '/h', runtimeRoot: '/pkg', vars: { stateRoot: '/st', seatState: '/ss' }, window: 'manual' }))
      .toBe('cd /pkg && /h/b /st/s /ss/x');
  });

  test('timeout stops the whole process group (no orphan)', async () => {
    const pidFile = join(dir, 'child.pid');
    const r = await runCommandLine({ command: `sleep 30 & echo $! > ${pidFile}; wait`, timeoutSec: 1 }, { graceMs: 500 });
    expect(r).toMatchObject({ outcome: 'error', timedOut: true, error: 'timed out after 1s' });
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    await new Promise(res => setTimeout(res, 700));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  });

  test('E4 synthetic: a generated trigger graph runs through the real graph runner → result ledger ⊕ stamp ⊕ log', async () => {
    const stateRoot = join(dir, 'state'); const seatState = join(dir, 'seat');
    mkdirSync(seatState, { recursive: true });
    const folder = join(dir, 'triggers');
    const policy = loadHostSchedulePolicy(REPO);
    const crontab = [
      `7 * * * * cd {home} && echo synthetic-ok > {stateRoot}/out.txt && echo to-log`,
      `8 * * * * echo boom >&2; exit 3`,
      `9 * * * * sleep 30`,
    ].join('\n');
    const report = classifyCrontab(crontab, policy);
    expect(report.rows.map(r => r.bucket)).toEqual(['hq', 'hq', 'hq']);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);
    const files = report.rows.map((row, i) => {
      const file = join(folder, `${row.graphId}.yaml`);
      writeFileSync(file, candidateTriggerYaml(row, i === 2 ? { ...policy, run: { ...policy.run, timeoutSec: 1 } } : policy));
      return { file, id: row.graphId! };
    });
    const run = (i: number) => runGraph(files[i]!.file, { runId: `e4-${i}`, quiet: true, deps: { root: stateRoot },
      input: { graphId: files[i]!.id, window: '2026-12-01T03:07:00.000Z', stage: 'live', attempt: 1, shadowDir: join(stateRoot, 'shadow'), vars: { stateRoot, seatState } } });
    const ledger = () => readFileSync(join(stateRoot, 'loops', 'host-schedule', 'runs.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const stamp = (i: number) => join(stateRoot, 'loops', 'host-schedule', `${files[i]!.id}.stamp`);

    const ok = await run(0);
    expect(ok.status).toBe('done');
    expect(ok.path).toEqual(['run', 'done']);
    expect(readFileSync(join(stateRoot, 'out.txt'), 'utf8')).toBe('synthetic-ok\n');
    expect(existsSync(stamp(0))).toBe(true);
    expect(ledger()[0]).toMatchObject({ graphId: files[0]!.id, runId: 'e4-0', window: '2026-12-01T03:07:00.000Z', outcome: 'ok', exitCode: 0, stdoutTail: 'to-log\n' });
    expect(readFileSync(join(stateRoot, 'loops', 'host-schedule', `${files[0]!.id}.log`), 'utf8')).toContain('to-log\n');

    const failed = await run(1);
    expect(failed.status).toBe('failed');
    expect(failed.path).toEqual(['run', 'failed']);
    expect(existsSync(stamp(1))).toBe(false);
    expect(ledger()[1]).toMatchObject({ outcome: 'fail', exitCode: 3, stderrTail: 'boom\n', error: 'command exited with code 3' });

    const hung = await run(2);
    expect(hung).toMatchObject({ status: 'failed', path: ['run', 'failed'], reason: 'run: timed out after 1s' });
    expect(existsSync(stamp(2))).toBe(false);
    expect(ledger()[2]).toMatchObject({ outcome: 'error', timedOut: true });
  }, 30_000);
});

test('deployed fail-to-done YAML records a failed launch, retries, and cards GUARDIAN once', async () => {
  await verifyHostScheduleFailure(dir);
}, 30_000);
