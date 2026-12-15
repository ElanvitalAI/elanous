#!/usr/bin/env bun
// DR-FAILOVER-ARG — 무인 비상 이전 그래프 실행 입구(가지에서 바로: `bun src/hq/dr-failover-cli.ts …` · 착지 전에도 돈다).
//   bun src/hq/dr-failover-cli.ts --commands <host CFG json> [--dry-run | --apply] [--runs-root <dir>] [--run-id <id> | --resume <id>] [--json]
//   판 기준 지정: … --pin-sha <40-hex>  (r0 가 옛 본부 설치본 대신 이 sha 를 고정 · 옛 본부 판 차이는 허용하고 기록)
//   VM entry: … --decision <verified DEC.json> --self <this host>  (admits the ladder's decision · refuses another target/unapproved/stale)
// 명령표(호스트 CFG · 저장소 밖) = { "commands": { "<node>|substitute:<port>|door:<door>|card|answer": [argv…] },
//                                  "brains": { "codex": [argv…], "openrouter": [argv…] }, "timeout_sec": 900 }
// 기본 --dry-run: 모든 명령에 --dry-run 이 붙는다(읽기 전용 탐침 · 바꾸는 노드는 «할 일»만). --apply 는 DR_FAILOVER_CONFIRM=TRANSFER 일 때만.
// 두뇌 명령은 stdin 으로 트리아지 입력(JSON)을 받고 stdout 에 {"recipe","cls","rationale"} JSON 한 줄. Claude 이름은 정책이 거절한다.
// ⛔ 그림자 모드 없음 · 비밀 출력 0(측정 문장은 redactMeasurement 를 거친다).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { admitDrDecision, commandDrFailoverPorts, loadDrFailoverHealPolicy, isForbiddenBrain, runDrFailoverGraph, type DrBrain, type DrDecisionFile } from './dr-failover.js';

interface Cfg { commands: Record<string, string[]>; brains?: Record<string, string[]>; timeout_sec?: number; env?: Record<string, string> }

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }
const has = (name: string) => process.argv.includes(name);

async function main(): Promise<number> {
  const cfgPath = arg('--commands');
  if (!cfgPath) { console.error('usage: dr-failover-cli --commands <cfg.json> [--dry-run|--apply] [--runs-root <dir>] [--run-id <id>|--resume <id>] [--json]'); return 2; }
  if (has('--apply') && has('--dry-run')) { console.error('--apply and --dry-run are exclusive'); return 2; }
  const apply = has('--apply');
  if (apply && process.env.DR_FAILOVER_CONFIRM !== 'TRANSFER') { console.error('apply refused: DR_FAILOVER_CONFIRM=TRANSFER (the crown-approved live drill) is required'); return 3; }
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8')) as Cfg;
  const timeoutMs = (cfg.timeout_sec ?? 900) * 1000;
  const runsRoot = arg('--runs-root') ?? join(effectiveInstanceRoot(), 'hq-dr-failover-runs');
  const resume = arg('--resume');
  const runId = resume ?? arg('--run-id') ?? `DRF-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${apply ? 'apply' : 'dry'}`;
  // Port scratch (pinned sha · paused rail triggers · restore receipt) is per run — a resume finds its own, a new run never reuses another's.
  // OP 12-14 01:3x 계획 B: --pin-sha = 판 기준을 사람이 지정(골든 eln sha) — r0 가 옛 본부 설치본 대신 이것을 고정 · build-pin 은 이 sha 로만.
  const pinSha = arg('--pin-sha');
  if (pinSha !== undefined && !/^[0-9a-f]{40}$/.test(pinSha)) { console.error('--pin-sha needs a 40-hex commit sha'); return 2; }
  const env = { ...process.env, ...(cfg.env ?? {}), DR_FAILOVER_MODE: apply ? 'apply' : 'dry-run', DR_FAILOVER_RUN_DIR: join(runsRoot, 'dr-failover', runId, 'ports'),
    ...(pinSha ? { DR_PIN_SHA: pinSha } : {}) };
  const run = (argv: readonly string[]) => {
    const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, env });
    return { status: r.status ?? (r.signal ? 128 : 1), stdout: r.stdout ?? '', stderr: `${r.stderr ?? ''}${r.error ? ` ${r.error.message}` : ''}` };
  };
  const policy = loadDrFailoverHealPolicy();
  const ports = commandDrFailoverPorts({ commands: cfg.commands, run, dryRun: !apply });
  const brains: DrBrain[] = Object.entries(cfg.brains ?? {}).filter(([name]) => !isForbiddenBrain(name, policy.brain.forbidden)).map(([name, argv]) => ({
    name,
    async triage(input) {
      const r = spawnSync(argv[0]!, argv.slice(1), { input: JSON.stringify(input), encoding: 'utf8', timeout: policy.brain.timeoutSec * 1000, env });
      if (r.status !== 0) throw new Error(`${name} rc=${r.status ?? r.signal}`);
      const line = (r.stdout ?? '').trim().split('\n').reverse().find((l) => l.trim().startsWith('{'));
      if (!line) throw new Error(`${name}: no JSON verdict`);
      return JSON.parse(line) as { recipe: string; rationale?: string };
    },
  }));
  // VM entry (DR-FAILOVER-VM-ENTRY): --decision <verified DEC.json> --self <this host> admits the control host's decision as the start.
  const decisionPath = arg('--decision');
  let input: Record<string, unknown> | undefined;
  if (decisionPath && !resume) {
    const self = arg('--self');
    if (!self) { console.error('--decision needs --self <this host>'); return 2; }
    const d = JSON.parse(readFileSync(decisionPath, 'utf8')) as DrDecisionFile;
    const adm = admitDrDecision(d, { self, nowMs: Date.now(), apply });
    if (!adm.ok) { console.log(`hq dr-failover: decision refused — ${adm.why} (no node ran)`); return 3; }
    input = { decision: adm.id, self };
  }
  if (pinSha) input = { ...(input ?? { decision: 'from-control-host' }), pin_sha: pinSha };
  const r = await runDrFailoverGraph({ ports, brains, runsRoot, dryRun: !apply, policy, ...(input ? { input } : {}), ...(resume ? { resumeRunId: resume } : { runId }) });
  if (has('--json')) console.log(JSON.stringify({ runId: r.runId, terminal: r.terminal, path: r.path, degraded: r.degraded, inserted: r.inserted, receipts: r.receipts, arg: r.argLedger, autopsy: r.autopsy, dir: r.dir }, null, 2));
  else {
    console.log(`hq dr-failover (${apply ? 'apply' : 'dry-run'}) run=${r.runId} → ${r.terminal} · graph rev ${r.graphRevision} · heals ${r.autopsy?.heals ?? 0}${r.degraded.length ? ` · degraded ${r.degraded.join(',')}` : ''}${r.surveyRed.length ? ` · SURVEY RED ${r.surveyRed.length}: ${[...new Set(r.surveyRed)].join(',')}` : ''}`);
    const label: Record<string, string> = { ok: 'GREEN', fail: 'RED  ', red: 'RED  ', deferred: 'DEFER' };
    for (const x of r.receipts) console.log(`  ${label[x.status] ?? x.status.toUpperCase().padEnd(5)} ${x.node.padEnd(16)} ${x.measurement}`);
    for (const x of r.argLedger.filter((y) => y.verb !== 'brain')) console.log(`  ARG ${x.verb} ${x.node} ${x.signature ?? ''} ${x.recipe ?? ''} ${x.effect ?? x.action ?? ''} ${x.insertedNode ?? ''} ${x.to ? `→ ${x.to}` : ''}`.trimEnd());
    console.log(`  ledger ${r.dir}`);
  }
  return r.terminal === 'survived' || r.terminal === 'declined' ? 0 : 1;
}

process.exitCode = await main();
