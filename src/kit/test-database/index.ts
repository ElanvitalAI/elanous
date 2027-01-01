// TESTS-BRING-THEIR-POSTGRES: an empty PostgreSQL for one test run, in a container on the same check server.
// 12-29: no server had a PostgreSQL, so every database test was red or skipped everywhere, and one repair undid the other.
// Never on HQ or on somebody's own machine. It listens on 127.0.0.1 only; its password is made for this run and is neither in a command line nor in a log.
// 세 얼굴: 관측 = the reason in the name of the skipped tests · 판단 근거 = graphs/policies/test-database.yaml ·
// 수복 = the label names the process it belongs to, and whoever comes next (a test, the server's clean-up) removes it once that process is gone.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { onHq } from '../heavy-offload/live.js';
import { policiesDir } from '../ops-values/reader.js';

export interface TestDatabasePolicy { readonly images: Readonly<Record<'x64' | 'arm64', string>>; readonly memory_mb: number; readonly ends_after_min: number; readonly answers_within_sec: number }
export interface DockerAnswer { readonly status: number | null; readonly stdout: string }
export interface TestDatabaseDeps {
  readonly docker: (args: readonly string[], timeoutMs: number) => DockerAnswer;
  /** Starts a container that hangs on this process: its input stays open as long as this process lives. `ended` = docker's exit code, null while it runs. */
  readonly start: (args: readonly string[], env: Readonly<Record<string, string>>) => { readonly ended: () => number | null };
  /** When the process with this number started, in the system's own words; null = there is no such process. */
  readonly started: (pid: number) => string | null;
  /** Why this machine starts no container for tests; null = a check server. */
  readonly refuses: () => string | null;
  /** A free port on 127.0.0.1. */
  readonly port: () => Promise<number>;
  /** null = it answered; otherwise the kind of error, never the address. */
  readonly answers: (url: string) => Promise<string | null>;
  readonly now: () => number;
}
export const TEST_DATABASE_LABEL = 'com.elanous.test-database';
const NAME = 'elanous-test-database-';
const ASK_MS = 20_000; // not-policy: one question to docker on the same machine
// Its input closes when the run that started it is gone, however that ended (bun test runs no exit hook, and a killed run none at all). Then the database is stopped.
const LEASH = 'exec 3<&0; (cat <&3 >/dev/null; while kill -INT $$; do sleep 1; done) 2>/dev/null & exec docker-entrypoint.sh "$@" 3<&-';
const NOT_STARTED = 125; // not-policy: docker's own exit code when it could not run the container
const PORTS = 3; // not-policy: tries when another process takes the free port first
const AGAIN_MS = 250; // not-policy: how often an answer is asked for while the database starts

export function loadTestDatabasePolicy(path = resolve(policiesDir(), 'test-database.yaml')): TestDatabasePolicy {
  const p = parse(readFileSync(path, 'utf8')) as TestDatabasePolicy;
  for (const cpu of ['x64', 'arm64'] as const) if (!/^[\w./-]+@sha256:[0-9a-f]{64}$/u.test(p?.images?.[cpu] ?? '')) throw new Error(`test-database.yaml: images.${cpu} must be named by its sha256 digest`);
  for (const key of ['memory_mb', 'ends_after_min', 'answers_within_sec'] as const) if (!(Number.isFinite(p[key]) && p[key] > 0)) throw new Error(`test-database.yaml: ${key} must be a positive number`);
  return p;
}

/** The image for this machine, by content: the same name wherever it came from. */
export const testDatabaseImage = (policy: TestDatabasePolicy): string => policy.images[process.arch === 'arm64' ? 'arm64' : 'x64'].split('@')[1]!;

/** A Linux server that is not HQ. */
function refusesHere(): string | null {
  if (process.platform !== 'linux') return 'not a Linux check server';
  if (onHq()) return 'this is HQ';
  try { if (/microsoft/iu.test(readFileSync('/proc/version', 'utf8'))) return 'this is a Windows computer of a person'; } catch { return 'the system could not be read'; }
  return null;
}
export const liveTestDatabaseDeps: TestDatabaseDeps = {
  docker: (args, timeoutMs) => { const r = spawnSync('docker', [...args], { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'] }); return { status: r.status, stdout: r.stdout ?? '' }; },
  start: (args, env) => {
    const child = spawn('docker', [...args], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, ...env } });
    let failed = false;
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { /* it ended first */ });
    child.unref(); (child.stdin as unknown as { unref?: () => void }).unref?.();
    return { ended: () => failed ? 1 : child.exitCode ?? (child.signalCode ? 1 : null) };
  },
  started: pid => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')[19] ?? null; } catch { return null; } },
  refuses: refusesHere,
  port: () => new Promise((done, fail) => { const s = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const a = s.address(); s.close(() => done((a as { port: number }).port)); }); }),
  answers: async url => {
    const { SQL } = await import('bun');
    const sql = new SQL({ url, max: 1, connectionTimeout: 2 }); // not-policy: one try, asked again until answers_within_sec
    try { await sql.unsafe('SELECT 1'); return null; } catch (error) { return String((error as { code?: unknown }).code ?? (error as Error).name); } finally { await sql.end().catch(() => {}); }
  },
  now: Date.now,
};

/** Removes the test databases whose own process is gone, and those older than one may become. Only what carries our name and our label is looked at; a row that cannot be read stays. */
export function removeLeftTestDatabases(o: { readonly apply: boolean }, deps: TestDatabaseDeps = liveTestDatabaseDeps, policy = loadTestDatabasePolicy()): { removed: string[]; kept: number } {
  const rows = deps.docker(['ps', '-a', '--no-trunc', '--filter', `name=^${NAME}`, '--filter', `label=${TEST_DATABASE_LABEL}`, '--format', `{{.ID}} {{.Label "${TEST_DATABASE_LABEL}"}}`], ASK_MS);
  const left: string[] = []; let kept = 0;
  for (const line of rows.status === 0 ? rows.stdout.split('\n').filter(Boolean) : []) {
    const m = /^([0-9a-f]{12,64}) (\d+)-(\d+)-(\d+)-[0-9a-f]+$/u.exec(line.trim());
    if (m && (deps.started(Number(m[2])) !== m[3] || deps.now() - Number(m[4]) > policy.ends_after_min * 60_000)) left.push(m[1]!); else kept++;
  }
  const removed = left.filter(id => !o.apply || deps.docker(['rm', '-f', '-v', id], ASK_MS).status === 0);
  return { removed, kept: kept + left.length - removed.length };
}

/** Starts one and gives its address with the way to end it, or says why this machine measures nothing. */
export async function throwAwayPostgres(deps: TestDatabaseDeps = liveTestDatabaseDeps, policy = loadTestDatabasePolicy()): Promise<{ url: string; end: () => void } | { notMeasured: string }> {
  const refused = deps.refuses();
  if (refused) return { notMeasured: refused };
  if (deps.docker(['info', '--format', '{{.ServerVersion}}'], ASK_MS).status !== 0) return { notMeasured: 'no docker on this server' };
  const image = testDatabaseImage(policy);
  if (deps.docker(['image', 'inspect', '--format', '{{.Id}}', image], ASK_MS).status !== 0) return { notMeasured: `the PostgreSQL image is not on ${hostname()}` };
  removeLeftTestDatabases({ apply: true }, deps, policy);
  const since = deps.started(process.pid);
  if (since === null) return { notMeasured: 'the own process could not be read' };
  let why = '';
  for (let n = 0; n < PORTS; n++) {
    // Own name, own password, own port for every start: a check beside this one never reaches this database, nor this one its.
    const run = `${process.pid}-${since}-${deps.now()}-${randomBytes(6).toString('hex')}`, name = NAME + run, password = randomBytes(24).toString('hex'), port = await deps.port();
    const end = () => { deps.docker(['rm', '-f', '-v', name], ASK_MS); };
    // The host's network with one address, 127.0.0.1: the firewall of a rented server drops what goes to docker's own network, so a published port never answers there.
    // scram for that address: the image trusts 127.0.0.1 without a password by default.
    // `-e NAME` without a value: docker takes the value from its environment, so no command line shows it.
    const box = deps.start(['run', '-i', '--rm', '--pull', 'never', '--name', name, '--label', `${TEST_DATABASE_LABEL}=${run}`, '--memory', `${policy.memory_mb}m`, '--memory-swap', `${policy.memory_mb}m`,
      '--network', 'host', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256', '--entrypoint', 'timeout', image, String(policy.ends_after_min * 60), 'sh', '-c', LEASH, 'sh', 'postgres',
      '-c', 'listen_addresses=127.0.0.1', '-c', `port=${port}`, '-c', 'fsync=off', '-c', 'max_connections=200'], { POSTGRES_PASSWORD: password });
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`, until = deps.now() + policy.answers_within_sec * 1000;
    for (;;) {
      const error = await deps.answers(url);
      if (error === null) return { url, end };
      why = error;
      if (deps.now() >= until) { end(); return { notMeasured: `the test database did not answer within ${policy.answers_within_sec} s: ${error}` }; }
      const code = box.ended();
      if (code === NOT_STARTED) return { notMeasured: `the test database did not start on ${hostname()}` };
      if (code !== null) break;   // It ended by itself: somebody took the port between the question and the start. Another port, then.
      await Bun.sleep(AGAIN_MS); // wait-reason: the empty database needs a few seconds to be made; bounded by answers_within_sec
    }
  }
  return { notMeasured: `the test database ended by itself on ${PORTS} ports: ${why}` };
}
