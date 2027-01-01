// RTCU-FANOUT-ONE-SENTENCE (대표 12-17 14:1x «Skydive 먼저 — 자동화로 속도» · 0.4.18) — one sentence → every eligible real machine
// at once → one receipt bundle card.
//
// S: the Skydive runner (win-scenario-runner) drives ONE Windows target per call: the first ledger host that fits, or one explicit
//    Parallels VM. Checking install · update · first run on elangram ⊕ a Parallels VM ⊕ an Azure VM meant three hand-run commands and
//    three receipts read side by side.
// C: the 01-08 demo scene ⑥ («한 문장 → 여러 컴퓨터») and the HQ's own real-machine checks both need N targets in parallel and one
//    verdict, and the design · Atelier Motion · browser teams need to add a scene without touching the runner.
// Q: how does one sentence pick a registered scene, run it on every eligible target in parallel, and come back as one card?
// A: 장면 등록 문 = graphs/policies/win-scenarios/<name>.yaml (steps ⊕ optional `says:` phrases · the runner already reads steps only).
//    `resolveSentence` picks the scene whose phrase the sentence contains (deterministic · model 0 — an ambiguous or unknown sentence is
//    refused with the candidates, never guessed). Targets = every ledger host the runner would accept (tags · health — no host
//    literal) ⊕ the explicit Parallels targets given on the command line (VMs are not ledger rows by design). Each target runs
//    `runScenario` in parallel (Parallels inside withSnapshot — the VM always ends reverted) and the bundle is one JSON ⊕ one card.
//
// 세 얼굴 — 관측: fanout/<id>/bundle.json ⊕ card.md (target · result · reason · steps · last frame · restore) · 판단 근거: per-target
//   win-receipt rows (unchanged) ⊕ the bundle verdict «pass only when every target passed and every VM was restored» · 수복과 인계:
//   a failed target keeps its own receipt and last frame; a VM that did not revert is named first on the card for OP.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { runFanoutLine, type FanoutLineTarget, type FanoutRestore } from './fanout-line.js';

const SCENES = resolve(import.meta.dir, '../../graphs/policies/win-scenarios');
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();

function officeFanoutPolicy(): { throttleLimit: number; perPcTimeoutMs: number } {
  const policy = parse(readFileSync(join(policiesDir(), 'office-fanout.yaml'), 'utf8')) as { throttleLimit?: unknown; perPcTimeoutMs?: unknown };
  const throttleLimit = Number(policy.throttleLimit);
  const perPcTimeoutMs = Number(policy.perPcTimeoutMs);
  if (!Number.isInteger(throttleLimit) || throttleLimit < 1 || !Number.isFinite(perPcTimeoutMs) || perPcTimeoutMs <= 0) {
    throw Error(`invalid office-fanout policy: throttleLimit=${String(policy.throttleLimit)} perPcTimeoutMs=${String(policy.perPcTimeoutMs)}`);
  }
  return { throttleLimit, perPcTimeoutMs };
}

/** The scene registry: every graphs/policies/win-scenarios/<name>.yaml with its `says:` phrases (the file name always counts). */
export function sceneRegistry(dir = SCENES): Array<{ scene: string; says: string[] }> {
  return readdirSync(dir).filter(f => /^[a-z][a-z0-9-]*\.yaml$/.test(f)).sort().map(f => {
    const scene = f.slice(0, -5);
    const doc = parse(readFileSync(join(dir, f), 'utf8')) as { says?: unknown } | null;
    const says = Array.isArray(doc?.says) ? doc!.says.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(norm) : [];
    return { scene, says: [scene, ...says] };
  });
}

/** Pure: sentence → one registered scene (the longest matching phrase wins · a tie between scenes or no match is refused). */
export function resolveSentence(sentence: string, registry = sceneRegistry()): { scene: string; phrase: string } {
  const s = norm(sentence);
  const hits = registry.flatMap(r => r.says.filter(p => s.includes(p)).map(phrase => ({ scene: r.scene, phrase })))
    .sort((a, b) => b.phrase.length - a.phrase.length);
  if (!hits.length) throw Error(`no registered scene matches «${sentence}» (scenes: ${registry.map(r => r.scene).join(' · ')})`);
  const best = hits.filter(h => h.phrase.length === hits[0]!.phrase.length);
  if (new Set(best.map(h => h.scene)).size > 1) throw Error(`ambiguous sentence «${sentence}»: ${[...new Set(best.map(h => h.scene))].join(' · ')}`);
  return hits[0]!;
}

/** One target's row. `run` = what the scenario itself returned (kept even when the VM did not revert · r1 m1) · `failedStep` ⊕
 *  `log` = the first failing step and the receipt's step log (receipt_dir-relative) so one card names both (r1 m2). */
export type FanoutRow = { target: string; kind: 'ledger' | 'prl'; result: string; run?: string; reason?: string; summary?: string[];
  failedStep?: string; log?: string; receipt?: unknown; lastFrame?: string; restore?: { ok: boolean; state: string; unstuck?: string };
  error?: string; ms: number };
export type FanoutTarget = FanoutLineTarget<Record<string, unknown>> & { kind: 'ledger' | 'prl' };

function lineCarrier(target: FanoutTarget): string | undefined {
  if (target.carrier) return target.carrier;
  return target.kind === 'prl' ? undefined : target.target;
}

function toRestore(value: unknown): FanoutRestore | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const restore = value as { ok?: unknown; state?: unknown; unstuck?: unknown };
  return typeof restore.ok === 'boolean' && typeof restore.state === 'string'
    ? { ok: restore.ok, state: restore.state, ...(typeof restore.unstuck === 'string' ? { unstuck: restore.unstuck } : {}) }
    : undefined;
}

/** Run targets through the office policy's global and per-carrier lanes, retaining one ordered row per target. */
export async function fanout(targets: readonly FanoutTarget[], signal?: AbortSignal): Promise<{ result: 'pass' | 'fail'; rows: FanoutRow[] }> {
  if (!targets.length) throw Error('no eligible target (ledger: tags · health · role — or give --prl-*)');
  const policy = officeFanoutPolicy();
  const line = await runFanoutLine(targets.map(t => ({ ...t, carrier: lineCarrier(t) })), {
    limit: policy.throttleLimit, timeoutMs: policy.perPcTimeoutMs, signal,
  });
  const rows = line.map((out, index): FanoutRow => {
    const t = targets[index]!;
    const base = { target: t.target, kind: t.kind, ms: out.ms } as FanoutRow;
    if (out.status === 'not started') return { ...base, result: 'not started', reason: out.error };
    if (out.status === 'stopped') return { ...base, result: 'stopped', reason: 'stop requested', ...(out.restore ? { restore: out.restore } : {}) };
    if (out.status === 'did not answer') return { ...base, result: 'did not answer', reason: out.error, ...(out.restore ? { restore: out.restore } : {}) };
    const value = out.value ?? {};
    const v = (t.kind === 'prl' ? (value.value as Record<string, unknown> | undefined) : value) ?? {};
    const returnedRestore = t.kind === 'prl' ? toRestore(value.restore) : out.restore;
    const error = value.error ?? out.error;
    const ran = String(v.result ?? (error ? 'fail' : 'fail'));
    const restore = returnedRestore;
    const result = restore && !restore.ok ? 'not-restored' : ran;
    const summary = Array.isArray(v.summary) ? v.summary as string[] : undefined;
    const failedStep = ran === 'pass' ? undefined : summary?.find(x => x.split(' ')[1] !== 'pass')?.split(' ')[0];
    const reason = v.reason ?? error;
    return { ...base, result, ...(result !== ran ? { run: ran } : {}),
      ...(reason ? { reason: String(reason) } : {}), ...(error ? { error: String(error) } : {}),
      ...(summary ? { summary } : {}), ...(failedStep ? { failedStep } : {}),
      ...(typeof v.log === 'string' ? { log: v.log } : {}), ...(v.receipt ? { receipt: v.receipt } : {}),
      ...(typeof v.lastFrame === 'string' ? { lastFrame: v.lastFrame } : {}),
      ...(restore ? { restore } : {}) };
  });
  return { result: rows.every(r => r.result === 'pass') ? 'pass' : 'fail', rows };
}

/** Pure: the bundle card (markdown) — unrestored VMs first, then failures, then passes. */
export function fanoutCard(b: { sentence?: string; scene: string; pr: number; head: string; result: string; rows: readonly FanoutRow[]; at: string }): string {
  const rank = (r: FanoutRow) => (r.restore && !r.restore.ok ? 0 : r.result !== 'pass' ? 1 : 2);
  const lines = [...b.rows].sort((a, c) => rank(a) - rank(c)).map(r => {
    const steps = r.summary ? `${r.summary.filter(s => / pass /.test(s)).length}/${r.summary.length} 단계` : '-';
    const vm = r.restore ? ` · 되돌림 ${r.restore.ok ? 'ok' : `실패(${r.restore.state})`}${r.restore.unstuck ? ` · ${r.restore.unstuck}` : ''}` : '';
    const ran = r.run ? `실행 ${r.run}: ` : '';
    const failed = r.result === 'pass' ? '' : `실패 단계 ${r.failedStep ?? r.reason ?? r.error ?? '?'}`;
    return `| ${r.target} | ${r.result === 'pass' ? '✅ pass' : `❌ ${r.result}`} | ${steps} | ${ran}${r.reason ?? r.error ?? ''}${vm} | ${failed} | ${receiptCell(r)} | ${r.lastFrame ?? ''} | ${Math.round(r.ms / 1000)}s |`;
  });
  // r1b/r1c — every target lists its own step lines (runScenario summary) under the table, in card order (unrestored → failed → passed).
  const detail = [...b.rows].sort((a, c) => rank(a) - rank(c)).filter(r => r.summary?.length)
    .flatMap(r => ['', `## ${r.target} — 단계`, ...r.summary!.map(s => `- ${s}`)]);
  return [`# 실기 묶음 — ${b.result === 'pass' ? '✅ 전부 통과' : '❌ 실패 있음'}`, '',
    `- 문장: ${b.sentence ?? '(장면 직접 지정)'} → 장면 \`${b.scene}\``, `- PR #${b.pr} · head ${b.head.slice(0, 12)} · ${b.at}`, '',
    '| 대상 | 결과 | 단계 | 사유 | 실패 단계 | 영수 | 마지막 프레임 | 시간 |', '|---|---|---|---|---|---|---|---|', ...lines, ...detail, ''].join('\n');
}

/** The receipt cell: the win-receipt row this target wrote (pr@head · at · log hash) ⊕ its step log path. */
function receiptCell(r: FanoutRow): string {
  const rec = (r.receipt && typeof r.receipt === 'object' ? r.receipt : {}) as { pr?: unknown; head?: unknown; at?: unknown; logSha256?: unknown };
  const row = typeof rec.at === 'string' && typeof rec.head === 'string'
    ? `영수 #${String(rec.pr)}@${rec.head.slice(0, 12)} ${rec.at}${typeof rec.logSha256 === 'string' ? ` · log ${rec.logSha256.slice(0, 12)}` : ''}` : '';
  return [row, r.log ?? ''].filter(Boolean).join(' · ');
}

/** Write bundle.json ⊕ card.md under <root>/<receipt_dir>/fanout/<id>/. */
export function writeBundle(dir: string, bundle: Parameters<typeof fanoutCard>[0]): { dir: string; card: string } {
  const out = join(dir, 'fanout', `${bundle.at.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  writeFileSync(join(out, 'bundle.json'), JSON.stringify(bundle, null, 1), { mode: 0o600 });
  const card = fanoutCard(bundle);
  writeFileSync(join(out, 'card.md'), card, { mode: 0o600 });
  return { dir: out, card };
}
