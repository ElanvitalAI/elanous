// HQ-AUTO-PARTIAL-PROMOTE · HQ-PROMOTE-FROM-MIRROR (CEO 12-01 «본부 휴지기를 정식 방법으로»): test-universe drill of the
// formal rest — final sync → `hq promote --partial --planned` → mail · cells · landings keep flowing on the standby → `hq handback`
// (write freeze → lease release → tier-1 return sync → home acquire). Two isolated host homes on one machine, a file lease
// store, the production transfer/promote/return code, and the real runbook shell/Python bodies. Seeded writers on both hosts
// try every write; only the fenced holder may write. Measured: double writes, lost writes, phase timings.
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hqFenceDecision, hqLease } from '../hq/hq.js';
import { fileLeaseStore, parseLease } from '../hq/lease.js';
import { checkPromotionMirror, promoteHq, type PromoteRunner } from '../hq/promote.js';
import { returnSyncThroughRunner, transferHq, type TransferDeps } from '../hq/transfer.js';
import { openMsgStore } from '../msg/msg-store.js';

export type HqHost = 'hq-home' | 'hq-standby';
export interface HqPartialPromoteResult {
  seed: number;
  pass: boolean;
  written: number;
  lost: string[];
  doubleWrites: number;
  /** Writes accepted on the standby after its lease was released (must be 0). */
  standbyWritesAfterRelease: number;
  phases: Record<'rest' | 'promote' | 'standbyWork' | 'handback' | 'afterReturn', number>;
  steps: { promote: string[]; handback: string[] };
  failures: string[];
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const sh = (script: string, home: string, env: Record<string, string> = {}) => {
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`, ...env } });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
};

/** Run the formal rest once in a fresh isolated world under `root`. */
export type HqPartialPromotePhase = 'before' | 'promoted' | 'standby' | 'handback' | 'after';
export interface HqPartialPromoteOptions {
  mirrorAgeSeconds?: number;
  /** Crontab both hosts report to transfer ③ (default: heartbeat ⊕ line-fenced cron). HQ-MOVE-TRIGGERS feeds the migrated one. */
  crontab?: string;
  /** Called at each phase boundary with the cron fence decision of either host (what the registry tick's hqGate asks). */
  onPhase?: (phase: HqPartialPromotePhase, fence: (host: HqHost) => { run: boolean; reason: string; holder?: string; generation?: number }) => void;
}

export function runHqPartialPromoteSimulation(root: string, seed: number, options: HqPartialPromoteOptions = {}): HqPartialPromoteResult {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const random = rng(seed);
  let now = 1_800_000_000;
  const store = fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => now);
  const home = (host: HqHost) => join(root, 'hosts', host);
  const activeState = (host: HqHost) => join(home(host), host === 'hq-home' ? '.elanous' : '.elanous-hqstate');
  const failures: string[] = [];
  const depsOf = (host: HqHost) => ({ config: { arbiter: 'local', hostName: host, standby: 'hq-standby', ttlSeconds: 300 }, store,
    hostPath: join(root, `${host}.host`), localPath: join(root, `${host}.local.json`), seenPath: join(root, `${host}.seen`),
    now: () => now, log: () => {}, promotionMarkerDir: join(root, `${host}.markers`),
    promote: () => { throw new Error('a planned rest never runs the emergency runbook'); } });

  for (const host of ['hq-home', 'hq-standby'] as const) {
    writeFileSync(join(root, `${host}.host`), `${host}\n`, { mode: 0o600 });
    mkdirSync(join(home(host), 'bin'), { recursive: true, mode: 0o700 });
    // The installed CLI only lints federation.yaml inside the runbook's Python; the isolated host carries a passing stand-in.
    writeFileSync(join(home(host), 'bin', 'elanous'), '#!/bin/sh\ncase "$*" in "federation lint --file "*) exit 0;; esac\nexit 9\n', { mode: 0o700 });
  }
  mkdirSync(join(home('hq-standby'), '.elanous-hqcfg'), { recursive: true, mode: 0o700 });
  writeFileSync(join(home('hq-standby'), '.elanous-hqcfg', 'config.json'), `${JSON.stringify({ hq: { hostName: 'hq-standby', arbiter: 'local' } })}\n`, { mode: 0o600 });
  mkdirSync(join(home('hq-standby'), '.elanous'), { recursive: true });
  writeFileSync(join(home('hq-standby'), '.elanous', 'config.json'), '{"host":"standby"}\n', { mode: 0o600 });

  // Home HQ tier 1: mail, cells + landings (the roster DB), federation.
  const hqState = activeState('hq-home');
  mkdirSync(join(hqState, 'release'), { recursive: true });
  openMsgStore(join(hqState, 'msg', 'messages.db')).close();
  const features = new Database(join(hqState, 'release', 'features.sqlite'));
  features.run('create table features (id text primary key)');
  features.run('create table landings (pr text primary key)');
  features.close();
  writeFileSync(join(hqState, 'federation.yaml'), 'version: 1\n');
  if (!hqLease('acquire', depsOf('hq-home'), { host: 'hq-home' }).ok) failures.push('seed lease');

  const accepted: string[] = [];
  let doubleWrites = 0;
  let standbyWritesAfterRelease = 0;
  let standbyReleased = false;
  /** Both hosts' fenced writers try the same write (cron on both · OPS); the lease decides who may write. */
  const tick = (label: string) => {
    now += 5;
    const kind = (['mail', 'cell', 'landing'] as const)[Math.floor(random() * 3)]!;
    const id = `${label}-${kind}-${accepted.length}`;
    const order: HqHost[] = random() < 0.5 ? ['hq-home', 'hq-standby'] : ['hq-standby', 'hq-home'];
    const allowed = order.filter((host) => hqFenceDecision('cron', depsOf(host)).run
      && (host === 'hq-home' || existsSync(join(activeState('hq-standby'), 'msg', 'messages.db'))));
    if (allowed.length > 1) doubleWrites++;
    for (const host of allowed.slice(0, 1)) {
      if (host === 'hq-standby' && standbyReleased) standbyWritesAfterRelease++;
      const state = activeState(host);
      if (kind === 'mail') { const m = openMsgStore(join(state, 'msg', 'messages.db')); try { m.post({ from: 'OPT', to: 'OP', kind: 'report', body: id }); } finally { m.close(); } }
      else { const db = new Database(join(state, 'release', 'features.sqlite')); try { db.run(kind === 'cell' ? 'insert into features values (?)' : 'insert into landings values (?)', [id]); } finally { db.close(); } }
      accepted.push(id);
    }
  };
  const applyMirror = (tag: string) => {
    // hq-survival-backup.sh t1 → apply_mirror: SQLite online backup, then an atomic stamp.
    const mirror = join(home('hq-standby'), '.elanous-hqstate-mirror');
    rmSync(mirror, { recursive: true, force: true });
    for (const rel of ['msg/messages.db', 'release/features.sqlite']) {
      mkdirSync(join(mirror, rel, '..'), { recursive: true });
      const r = spawnSync('sqlite3', [join(hqState, rel), `.backup '${join(mirror, rel)}'`], { encoding: 'utf8' });
      if (r.status !== 0) failures.push(`mirror backup ${rel}: ${r.stderr}`);
    }
    // #46208 requires a redacted source config for a first promotion.
    writeFileSync(join(mirror, 'config.redacted.json'), JSON.stringify({ telegram: { enabled: false } }), { mode: 0o600 });
    copyFileSync(join(hqState, 'federation.yaml'), join(mirror, 'federation.yaml'));
    writeFileSync(join(mirror, '.mirror-applied'), `${Number(spawnSync('date', ['+%s'], { encoding: 'utf8' }).stdout.trim()) - (options.mirrorAgeSeconds ?? 0)} ${tag}\n`);
  };

  const cron = options.crontab ?? '*/2 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n';
  const phase = (name: HqPartialPromotePhase) => options.onPhase?.(name, (host) => {
    const d = hqFenceDecision('cron', depsOf(host));
    return { run: d.run, reason: d.reason, ...(d.holder !== undefined ? { holder: d.holder } : {}), ...(d.generation !== undefined ? { generation: d.generation } : {}) };
  });
  const run: TransferDeps['run'] = (host, script) => {
    const h = host as HqHost;
    if (h !== 'hq-home' && h !== 'hq-standby') return { status: 255, stdout: '', stderr: `unknown host ${host}` };
    if (script.includes("home/'.elanous-hq/host'")) return { status: 0, stdout: `${h}\n`, stderr: '' };
    if (script.includes('fence-audit --json')) return { status: 0, stdout: `${cron}---HQ-AUDIT---\n[]\n`, stderr: '' };
    if (script.startsWith('elanous hq fence --role cron --')) {
      const decision = hqFenceDecision('cron', depsOf(h));
      return decision.run ? { status: 0, stdout: `HQ_FENCE_ALLOWED:${decision.generation}`, stderr: '' } : { status: 0, stdout: '', stderr: `hq fence: skip · ${decision.reason}` };
    }
    if (script.includes('lease release')) {
      const match = script.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
      const result = match ? hqLease('release', depsOf(h), { expectedHolder: match[1], expectedGeneration: Number(match[2]) }) : { ok: false as const, reason: 'missing expectation' };
      if (result.ok && h === 'hq-standby') standbyReleased = true;
      return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' } : { status: 2, stdout: '', stderr: result.reason };
    }
    if (script.includes('lease acquire')) {
      const result = hqLease('acquire', depsOf(h), { host: h });
      return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' } : { status: 2, stdout: '', stderr: result.reason };
    }
    // The return snapshot and restore are the production shell scripts, run in the host's isolated home.
    return sh(script, home(h), { ELANOUS_STATE_DIR: join(home(h), '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit' });
  };
  const promoteRunner: PromoteRunner = {
    lease: () => { const record = parseLease(store.read().raw); return { holder: record?.holder ?? null, generation: record?.generation ?? null, expired: !record || record.renewedAt === 0 || now - record.renewedAt > record.ttlSeconds }; },
    run(host, script) {
      if (host !== 'hq-standby') return { status: 255, stdout: '', stderr: 'promotion targets the standby only' };
      if (script.includes('index.html present')) return { status: 0, stdout: 'index.html present', stderr: '' };
      if (script.includes('codex mcp list')) return { status: 0, stdout: 'MCP entries=3', stderr: '' };
      if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=hq-standby', stderr: '' };
      if (script.includes('promote lock held')) return { status: 0, stdout: 'port=31416 available', stderr: '' };
      if (script.includes('nexus run')) return { status: 0, stdout: 'health=200 port=31416 pid=81 listener_pid=81', stderr: '' };
      if (script.includes('steward mode rescue')) return { status: 0, stdout: '{"mode":"rescue"}', stderr: '' };
      if (script.includes('promote.lock')) return { status: 0, stdout: '', stderr: '' };
      // Mirror freshness, the pinned copy and the target hq config are the production Python bodies.
      return sh(script, home('hq-standby'));
    },
  };
  const transferDeps: TransferDeps = {
    store, run, confirm: () => true, home: 'hq-home', standby: 'hq-standby', journalDir: join(root, 'journal'),
    mirrorCheck: (host) => checkPromotionMirror(host, promoteRunner),
    promote: (host) => promoteHq(host, true, promoteRunner),
    reallocatePools: () => 0,
    returnSync: (from, to) => returnSyncThroughRunner(from, to, run, (fromHost, ts) => `${join(home(fromHost as HqHost), '.elanous-hqstate-return', ts)}/`),
  };

  const clock = () => performance.now();
  const phases = { rest: 0, promote: 0, standbyWork: 0, handback: 0, afterReturn: 0 };
  let t = clock();
  for (let i = 0; i < 3 + Math.floor(random() * 5); i++) tick('before');
  phase('before');
  applyMirror(`sim-${seed}`); // A1 final sync (runbook: new work paused before it)
  phases.rest = clock() - t; t = clock();
  const promoted = transferHq('promote', true, transferDeps);
  phases.promote = clock() - t; t = clock();
  phase('promoted');
  if (!promoted.ok) failures.push(`promote: ${promoted.steps.filter((s) => s.status === 'failed').map((s) => `${s.step} ${s.measurement}`).join(' · ')}`);
  for (let i = 0; i < 5 + Math.floor(random() * 10); i++) tick('standby');
  phases.standbyWork = clock() - t; t = clock();
  phase('standby');
  const handback = transferHq('handback', true, transferDeps);
  phases.handback = clock() - t; t = clock();
  phase('handback');
  if (!handback.ok) failures.push(`handback: ${handback.steps.filter((s) => s.status === 'failed').map((s) => `${s.step} ${s.measurement}`).join(' · ')}`);
  for (let i = 0; i < 2 + Math.floor(random() * 4); i++) tick('after');
  phases.afterReturn = clock() - t;
  phase('after');

  // Every accepted write must be on the home HQ at the end (mail · cells · landings).
  const present = new Set<string>();
  const mail = openMsgStore(join(hqState, 'msg', 'messages.db'));
  try { for (const m of mail.list('OP')) present.add(m.body); } finally { mail.close(); }
  const finalDb = new Database(join(hqState, 'release', 'features.sqlite'), { readonly: true });
  try {
    for (const row of finalDb.query('select id from features').all() as Array<{ id: string }>) present.add(row.id);
    for (const row of finalDb.query('select pr from landings').all() as Array<{ pr: string }>) present.add(row.pr);
  } finally { finalDb.close(); }
  const lost = accepted.filter((id) => !present.has(id));
  const finalLease = parseLease(store.read().raw);
  if (finalLease?.holder !== 'hq-home' || finalLease.generation !== 3) failures.push(`final lease ${finalLease?.holder}@${finalLease?.generation}`);
  if (!existsSync(join(hqState, 'msg', `messages.db.pre-return-${handback.steps.find((s) => s.step === '⑥ return sync')?.measurement.match(/return-snapshot=(\S+)/)?.[1] ?? 'x'}`))) failures.push('pre-return copy missing');
  return {
    seed, written: accepted.length, lost, doubleWrites, standbyWritesAfterRelease, phases,
    steps: { promote: promoted.steps.map((s) => `${s.step}:${s.status}`), handback: handback.steps.map((s) => `${s.step}:${s.status}`) },
    failures,
    pass: failures.length === 0 && lost.length === 0 && doubleWrites === 0 && standbyWritesAfterRelease === 0
      && accepted.some((id) => id.startsWith('standby-')),
  };
}
