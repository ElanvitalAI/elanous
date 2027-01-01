import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { railLedgerRun } from '../cli/rail-ledger-cli.js';
import { runGraph } from '../graph-runner/runner.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import {
  DESIRED_FILENAME,
  DESIRED_PREV_FILENAME,
  pinDesiredSha,
  readDesiredRecord,
} from '../kit/stage-ledger/rail-desired.js';
import {
  candidateTriggerYaml,
  classifyCrontab,
  HOST_SCHEDULE_RECIPES_YAML,
  loadHostSchedulePolicy,
} from './host-schedule-migrate.js';
import { hostScheduleRun } from './host-schedule-run.js';

const REPO = resolve(import.meta.dir, '../..');
const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);

let workDir = '';

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'host-schedule-run-reg-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('RAIL-HOSTS-FROM-WORLD-FACTS-2 · host-schedule-run regression suite', () => {
  test('nonzero pre-cron exits return outcome=fail without touching the success stamp', async () => {
    const stateRoot = join(workDir, 'state');
    const seatState = join(workDir, 'seat');
    const policy = loadHostSchedulePolicy(REPO);
    const stampPath = join(stateRoot, 'loops', 'host-schedule', 'pre-cron-exit.stamp');
    const logPath = join(stateRoot, 'loops', 'host-schedule', 'pre-cron-exit.log');
    mkdirSync(seatState, { recursive: true });

    const failRes = await hostScheduleRun({
      graphId: 'cron-pre-fail',
      runId: 'run-fail-9',
      input: {
        window: '2026-12-08T00:00:00.000Z',
        stage: 'live',
        vars: { stateRoot, seatState },
      },
      nodeInput: {
        command: 'echo failing >&2; exit 9',
        timeout_sec: policy.run.timeoutSec,
        stamp: stampPath,
        log: logPath,
      },
    }, { home: workDir, runtimeRoot: REPO });

    expect(failRes).toMatchObject({
      graphId: 'cron-pre-fail',
      runId: 'run-fail-9',
      outcome: 'fail',
      exitCode: 9,
      timedOut: false,
      stderrTail: 'failing\n',
      error: 'command exited with code 9',
    });
    expect(existsSync(stampPath)).toBe(false);

    const ledgerRows = readFileSync(join(stateRoot, 'loops', 'host-schedule', 'runs.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>);
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]).toMatchObject({ outcome: 'fail', exitCode: 9, error: 'command exited with code 9' });

    const okRes = await hostScheduleRun({
      graphId: 'cron-pre-ok',
      runId: 'run-ok-0',
      input: {
        window: '2026-12-08T00:01:00.000Z',
        stage: 'live',
        vars: { stateRoot, seatState },
      },
      nodeInput: {
        command: 'echo ok',
        timeout_sec: policy.run.timeoutSec,
        stamp: stampPath,
        log: logPath,
      },
    }, { home: workDir, runtimeRoot: REPO });

    expect(okRes).toMatchObject({ outcome: 'ok', exitCode: 0, timedOut: false });
    expect(existsSync(stampPath)).toBe(true);
  });

  test('recipe entrypoint resolves runtimeRoot when cron does not provide it', async () => {
    const stateRoot = join(workDir, 'state');
    const seatState = join(workDir, 'seat');
    const env = { ...process.env };
    delete env.ELANOUS_RUNTIME_ROOT;
    mkdirSync(seatState, { recursive: true });

    const result = await hostScheduleRun({
      graphId: 'cron-hq-retire-old-daily',
      runId: 'run-runtime-root-0',
      input: {
        window: '2026-12-13T18:49:12.705Z',
        stage: 'live',
        vars: { stateRoot, seatState },
      },
      nodeInput: {
        command: 'bun "$ELANOUS_RUNTIME_ROOT/src/loops/host-schedule-run.ts" --dry-run',
        timeout_sec: 30, // Source: R-TST17; fixture allowance above the 1.85s run recorded in evidence/FU-RECOVERY-6E925F0ACF55B154CB53-1769.md, not a production limit.
      },
    }, { home: workDir, runtimeRoot: REPO, env });

    expect(result).toMatchObject({ outcome: 'ok', exitCode: 0, timedOut: false });
    expect(result.stderrTail).toBe('');
  });

  test('migrated pre-cron trigger graph routes nonzero exits to failed instead of done', async () => {
    const stateRoot = join(workDir, 'state');
    const seatState = join(workDir, 'seat');
    const triggers = join(workDir, 'triggers');
    mkdirSync(seatState, { recursive: true });
    mkdirSync(triggers, { recursive: true });

    const policy = loadHostSchedulePolicy(REPO);
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const row = classifyCrontab(`8 * * * * echo "pre-cron-fail token=${secret}" >&2; exit 9`, policy).rows[0];
    expect(row?.bucket).toBe('hq');
    expect(row?.graphId).toBeTruthy();

    const file = join(triggers, `${row!.graphId!}.yaml`);
    writeFileSync(join(triggers, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);
    writeFileSync(file, candidateTriggerYaml(row!, policy));

    const result = await runGraph(file, {
      runId: 'reg-rc9',
      quiet: true,
      deps: { root: stateRoot },
      input: {
        graphId: row!.graphId!,
        window: '2026-12-08T00:08:00.000Z',
        stage: 'live',
        attempt: 1,
        shadowDir: join(stateRoot, 'shadow'),
        vars: { stateRoot, seatState },
      },
    });

    expect(result.status).toBe('failed');
    expect(result.path).toEqual(['run', 'failed']);
    expect(result.reason).toBe('run: exit 9: pre-cron-fail token=***');
    expect(result.reason).not.toContain(secret);
    expect(existsSync(join(stateRoot, 'loops', 'host-schedule', `${row!.graphId!}.stamp`))).toBe(false);

    const rows = readFileSync(join(stateRoot, 'loops', 'host-schedule', 'runs.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>);
    expect(rows[0]).toMatchObject({
      graphId: row!.graphId!,
      runId: 'reg-rc9',
      outcome: 'fail',
      exitCode: 9,
      reason: 'exit 9: pre-cron-fail token=***',
      stderrTail: `pre-cron-fail token=${secret}\n`,
    });
  }, 30_000);

  test('migrated trigger graph falls back to non-JSON stdout, handles silent failure, and bounds long diagnostics', async () => {
    const stateRoot = join(workDir, 'state');
    const seatState = join(workDir, 'seat');
    const triggers = join(workDir, 'triggers');
    mkdirSync(seatState, { recursive: true });
    mkdirSync(triggers, { recursive: true });
    writeFileSync(join(triggers, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML);

    const policy = loadHostSchedulePolicy(REPO);
    const runCase = async (cronCmd: string, runId: string) => {
      const row = classifyCrontab(`8 * * * * ${cronCmd}`, policy).rows[0]!;
      const file = join(triggers, `${row.graphId}.yaml`);
      writeFileSync(file, candidateTriggerYaml(row, policy));
      const res = await runGraph(file, {
        runId,
        quiet: true,
        deps: { root: stateRoot },
        input: {
          graphId: row.graphId!,
          window: '2026-12-08T00:08:00.000Z',
          stage: 'live',
          attempt: 1,
          shadowDir: join(stateRoot, 'shadow'),
          vars: { stateRoot, seatState },
        },
      });
      return { res, stamp: join(stateRoot, 'loops', 'host-schedule', `${row.graphId}.stamp`) };
    };

    const stdoutCase = await runCase('echo stdout-diagnostic; echo \'{"ignored":true}\'; exit 7', 'reg-stdout');
    expect(stdoutCase.res.status).toBe('failed');
    expect(stdoutCase.res.path).toEqual(['run', 'failed']);
    expect(stdoutCase.res.reason).toBe('run: exit 7: stdout-diagnostic');
    expect(existsSync(stdoutCase.stamp)).toBe(false);

    const silentCase = await runCase('exit 5', 'reg-silent');
    expect(silentCase.res.status).toBe('failed');
    expect(silentCase.res.path).toEqual(['run', 'failed']);
    expect(silentCase.res.reason).toBe('run: exit 5');
    expect(existsSync(silentCase.stamp)).toBe(false);

    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const longRes = await hostScheduleRun({
      graphId: 'cron-long-secret',
      runId: 'run-long-secret',
      input: {
        window: '2026-12-08T00:08:00.000Z',
        stage: 'live',
        vars: { stateRoot, seatState },
      },
      nodeInput: {
        command: `echo "token=${secret} ${'a'.repeat(400)}" >&2; exit 2`,
        timeout_sec: policy.run.timeoutSec,
      },
    }, { home: workDir, runtimeRoot: REPO });
    expect(longRes.outcome).toBe('fail');
    expect(longRes.exitCode).toBe(2);
    expect(typeof longRes.reason).toBe('string');
    const reason = String(longRes.reason);
    expect(reason.startsWith('exit 2: token=*** ')).toBe(true);
    expect(reason).not.toContain(secret);
    expect(reason.endsWith('…')).toBe(true);
    expect(reason.length).toBeLessThanOrEqual(300); // source: graphs/policies/trigger-registry.yaml failure_why.max_chars
  }, 30_000);

  test('partial-rail DESIRED.json updates depend on Linux-headquarters eligibility rather than msb1 and minim5 presence', async () => {
    const stateRoot = join(workDir, 'state');
    const railDir = join(stateRoot, 'rail');
    const facts = resolveFacts({
      policy: null,
      actors: [
        { host: 'msb1', tags: ['os:macos', 'role:hand'], registryHealth: 'ready' },
        { host: 'minim5', tags: ['os:macos', 'role:hand'], registryHealth: 'ready' },
        { host: 'hq-macos', tags: ['os:macos', 'role:hq'], registryHealth: 'ready' },
        { host: 'hq-linux-down', tags: ['os:linux', 'role:hq'], registryHealth: 'down' },
        { host: 'hq-linux-live', tags: ['os:linux', 'role:hq'], registryHealth: 'ready' },
      ].map(({ host, tags, registryHealth }) => ({
        id: `host:${host}`,
        kind: 'host',
        host,
        declaredState: 'on',
        state: 'on',
        reason: null,
        meta: { tags, registryHealth },
      })),
    });

    const dispatched: Array<string | undefined> = [];
    const runPartial = (hosts: string) => railLedgerRun(
      ['install'],
      {
        stateRoot,
        facts,
        env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:linux-hq-eligibility' },
        spawn: (_argv, env) => {
          dispatched.push(env.RAIL_EXPECTED_SHA);
          return 0;
        },
      },
      { railDir, pin: SHA_2, hosts },
    );

    expect(pinDesiredSha({ railDir, stateRoot, sha: SHA_1, by: 'OP' }).ok).toBe(true);
    const seededRaw = readFileSync(join(railDir, DESIRED_FILENAME), 'utf8');

    // Having msb1 and minim5 (without an eligible os:linux role:hq host) must NOT update global DESIRED.json.
    expect(await runPartial('msb1 minim5')).toBe(0);
    expect(readFileSync(join(railDir, DESIRED_FILENAME), 'utf8')).toBe(seededRaw);
    expect(existsSync(join(railDir, DESIRED_PREV_FILENAME))).toBe(false);

    // Non-Linux HQ or unhealthy Linux HQ alongside msb1/minim5 still must NOT update global DESIRED.json.
    expect(await runPartial('msb1 minim5 hq-macos hq-linux-down')).toBe(0);
    expect(readFileSync(join(railDir, DESIRED_FILENAME), 'utf8')).toBe(seededRaw);
    expect(existsSync(join(railDir, DESIRED_PREV_FILENAME))).toBe(false);

    // An eligible ready Linux headquarters updates global DESIRED.json even when msb1 and minim5 are absent.
    expect(await runPartial('hq-linux-live')).toBe(0);
    expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(SHA_2);
    expect(readDesiredRecord(join(railDir, DESIRED_PREV_FILENAME))?.sha).toBe(SHA_1);
    expect(dispatched).toEqual([SHA_2, SHA_2, SHA_2]);
  });
});

test('Windows without sh reports needs-sh and leaves the stamp absent', async () => {
  const stamp = join(workDir, 'stamp');
  const row = await hostScheduleRun({
    input: { vars: { stateRoot: workDir, seatState: workDir } },
    nodeInput: { command: 'echo hi', stamp },
  }, { home: workDir, shellDeps: { platform: 'win32', env: {}, existsSync: () => false, gitExecPath: () => undefined } });
  expect(row.outcome).toBe('error');
  expect(row.error).toBe('needs-sh');
  expect(existsSync(stamp)).toBe(false);
});
