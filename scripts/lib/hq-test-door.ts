import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { hqLocalHostName } from '../../src/hq/hq.js';
import { hostsFor, resourceFacts, type ResourceFacts } from '../../src/kit/resource-facts/index.js';

export const TEST_DOOR_CHECKED_ENV = 'ELANOUS_TEST_DOOR_CHECKED';

export type TestDoorKind = 'bun-test' | 'deterministic';

export interface HqTestDoorInput {
  readonly kind: TestDoorKind;
  readonly argv?: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface HqTestDoorDeps {
  readonly readFacts?: () => ResourceFacts;
  readonly localHostName?: () => string;
  readonly osHostName?: () => string;
  readonly probeHost?: (host: string) => boolean;
}

export type HqTestDoorDecision =
  | { readonly allow: true; readonly isHq: boolean; readonly reason: string | null; readonly host: string; readonly candidates: readonly string[] }
  | { readonly allow: false; readonly isHq: true; readonly exitCode: number; readonly host: string; readonly remoteHost: string; readonly remoteCommand: string; readonly message: string };

const shortHost = (name: string): string =>
  name.trim().toLowerCase().replace(/\.$/, '').replace(/\.local$/, '').split('.')[0] ?? '';

function defaultProbeHost(host: string): boolean {
  const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', host, 'true'], {
    encoding: 'utf8',
    timeout: 5_000,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  return result.status === 0;
}

function shellQuote(arg: string): string {
  return /^[A-Za-z0-9_./:=+-]+$/u.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function formatTestArgs(argv: readonly string[], cwd: string): string[] {
  return argv.map((arg) => {
    if (!arg || arg.startsWith('-')) return arg;
    if (!isAbsolute(arg)) return arg;
    const rel = relative(cwd, arg);
    return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : arg;
  });
}

export function buildRemoteTestCommand(kind: TestDoorKind, argv: readonly string[] = [], cwd: string = process.cwd()): string {
  if (kind === 'deterministic') {
    const extra = argv.filter((arg) => arg !== '--dots');
    const base = ['eln', 'offload', 'run', '--', 'bun', 'run', 'test:deterministic', ...extra];
    return base.map(shellQuote).join(' ');
  }
  const formatted = formatTestArgs(argv, cwd);
  const base = ['eln', 'offload', 'run', '--', 'bun', 'test', ...formatted];
  return base.map(shellQuote).join(' ');
}

/**
 * Enforce the HQ test door:
 * - Remote-role hosts run tests unchanged.
 * - HQ-role hosts (from the world ledger) reject direct file tests and `test:deterministic`
 *   when at least one remote `test-run` host is reachable, printing the remote command.
 * - When all remote `test-run` hosts are absent or unreachable, execution proceeds with the reason.
 */
export function evaluateHqTestDoor(input: HqTestDoorInput, deps: HqTestDoorDeps = {}): HqTestDoorDecision {
  const env = input.env ?? process.env;
  const cwd = input.cwd ?? process.cwd();
  const osHost = (deps.osHostName ?? hostname)();
  let localHost = osHost;
  try {
    localHost = (deps.localHostName ?? hqLocalHostName)();
  } catch {
    localHost = osHost;
  }

  if (env[TEST_DOOR_CHECKED_ENV] === '1' || env.ELANOUS_GATE_REMOTE_CHILD === '1' || env.KUBERNETES_SERVICE_HOST) {
    return { allow: true, isHq: false, reason: null, host: localHost, candidates: [] };
  }

  let facts: ResourceFacts;
  try {
    facts = (deps.readFacts ?? (() => resourceFacts({
      fresh: true,
      ...(env.RESOURCE_FACTS_LEDGER?.trim() ? { ledgerPath: env.RESOURCE_FACTS_LEDGER.trim() } : {}),
      ...(env.RESOURCE_FACTS_POLICY?.trim() ? { policyFile: env.RESOURCE_FACTS_POLICY.trim() } : {}),
    })))();
  } catch {
    return { allow: true, isHq: false, reason: null, host: localHost, candidates: [] };
  }

  const hqSet = new Set(
    facts.hosts
      .filter((h) => h.hq === true || h.tags?.includes('role:hq'))
      .map((h) => shortHost(h.host))
      .filter(Boolean),
  );
  if (hqSet.size === 0) {
    return { allow: true, isHq: false, reason: null, host: localHost, candidates: [] };
  }

  const selfNames = new Set([shortHost(localHost), shortHost(osHost)].filter(Boolean));
  const isHq = [...selfNames].some((name) => hqSet.has(name));
  if (!isHq) {
    return { allow: true, isHq: false, reason: null, host: localHost, candidates: [] };
  }

  const ledgerHosts = facts.hosts.some((h) => h.source === 'ledger')
    ? facts.hosts.filter((h) => h.source === 'ledger')
    : facts.hosts;
  const candidates = hostsFor('test-run', { facts: { ...facts, hosts: ledgerHosts } }).filter((h) => {
    const s = shortHost(h);
    return s && !hqSet.has(s) && !selfNames.has(s);
  });

  if (candidates.length === 0) {
    return {
      allow: true,
      isHq: true,
      reason: 'no routable remote test-run host in world ledger',
      host: localHost,
      candidates: [],
    };
  }

  const probe = deps.probeHost ?? defaultProbeHost;
  const reachable = candidates.find((candidate) => {
    try {
      return probe(candidate);
    } catch {
      return false;
    }
  });

  if (!reachable) {
    return {
      allow: true,
      isHq: true,
      reason: `all remote test-run hosts unreachable (${candidates.join(', ')})`,
      host: localHost,
      candidates,
    };
  }

  const remoteCommand = buildRemoteTestCommand(input.kind, input.argv ?? [], cwd);
  const label = input.kind === 'deterministic' ? 'test:deterministic' : 'bun test';
  const message = [
    `[hq-test-door] Refused direct ${label} on headquarters host (${localHost}); remote host ${reachable} is available.`,
    `[hq-test-door] Run remotely: ${remoteCommand}`,
  ].join('\n');

  return {
    allow: false,
    isHq: true,
    exitCode: 2,
    host: localHost,
    remoteHost: reachable,
    remoteCommand,
    message,
  };
}
