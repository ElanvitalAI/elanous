// `eln fed health tail|post|telegram` — FED-HEALTH-JOINT-LEDGER (0.4.13 P0 · 대표 12-13 08:2x): the OP ⊕ GUARDIAN joint health ledger
// (<state>/elan/organs/fed-health-sweep/joint.jsonl · graphs/policies/fed-health-ledger.yaml). tail = what Claude OP reads at every
// :13 audit · post = the one door for observe/diagnose/prescribe/verify/escalate/report/request rows (GUARDIAN↔OP 공문 · HOURLY-HEAL) ·
// telegram = the P0 fold (one card per fold_min).
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { FED_HEALTH_KINDS, fedHealthLedgerPath, parseSinceMs, readFedHealthPolicy, readFedHealthRows, type FedHealthKind, type FedHealthRow, type FedHealthSeverity } from '../kit/fed-health-ledger/index.js';

const KST = (iso: string): string => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(5, 16).replace('T', ' ');

export function formatFedHealthRow(r: FedHealthRow): string {
  return `${KST(r.at)} ${r.severity} ${r.kind.padEnd(9)} ${r.from}${r.to ? `→${r.to}` : ''} [${r.class}] ${r.subject.slice(0, 70)} — ${r.body.slice(0, 140)}`
    + `${r.owner ? ` · 주인 ${r.owner}` : ''}${r.due ? ` · 기한 ${KST(r.due)}` : ''}${r.verdict ? ` · ${r.verdict}` : ''}`;
}

export function runFedHealthTailCli(opts: { since?: string; limit?: string; kind?: string; class?: string; severity?: string; json?: boolean }, stateRoot = effectiveInstanceRoot(), now = new Date()): number {
  const policy = readFedHealthPolicy();
  if (!policy) { console.error('fed health: graphs/policies/fed-health-ledger.yaml unreadable'); return 1; }
  const sinceMs = parseSinceMs(opts.since, 60 * 60_000);
  const limit = Math.max(1, Math.min(1000, Number(opts.limit ?? 30) || 30));
  const rows = readFedHealthRows(stateRoot, policy)
    .filter(r => now.getTime() - Date.parse(r.at) <= sinceMs)
    .filter(r => !opts.kind || r.kind === opts.kind)
    .filter(r => !opts.class || r.class === opts.class)
    .filter(r => !opts.severity || r.severity === opts.severity.toUpperCase())
    .slice(-limit);
  if (opts.json) { console.log(JSON.stringify(rows)); return 0; }
  const all = readFedHealthRows(stateRoot, policy).filter(r => now.getTime() - Date.parse(r.at) <= sinceMs);
  const count = (k: FedHealthKind): number => all.filter(r => r.kind === k).length;
  const observed = all.filter(r => r.kind === 'observe');
  const prescribed = new Set(all.filter(r => r.kind === 'prescribe' && r.parent).map(r => r.parent!));
  const verified = new Set(all.filter(r => r.kind === 'verify' && r.parent).map(r => r.parent!));
  const overdue = all.filter(r => r.kind === 'prescribe' && r.due && Date.parse(r.due) < now.getTime() && !verified.has(r.id)).length;
  console.log(`연방 건강 원장 · 최근 ${opts.since ?? '60m'} · 관측 ${count('observe')} · 처방 ${count('prescribe')} (미처방 ${observed.filter(r => !prescribed.has(r.id)).length}) · 판정 ${count('verify')} · 올림 ${count('escalate')} · 공문 ${count('report') + count('request')} · 기한 넘김 ${overdue}`);
  for (const r of rows) console.log(formatFedHealthRow(r));
  if (!rows.length) console.log(`(행 없음 · ${fedHealthLedgerPath(stateRoot, policy)})`);
  return 0;
}

export function runFedHealthPostCli(kind: string, opts: { from?: string; to?: string; subject?: string; body?: string; class?: string; severity?: string; owner?: string; due?: string; parent?: string; verdict?: string; metric?: string; ref?: string[]; id?: string; json?: boolean }, stateRoot = effectiveInstanceRoot(), now = new Date()): number {
  if (!(FED_HEALTH_KINDS as readonly string[]).includes(kind)) { console.error(`fed health post: kind = ${FED_HEALTH_KINDS.join('|')}`); return 2; }
  if (!opts.from || !opts.subject || !opts.body) { console.error('fed health post: --from · --subject · --body required'); return 2; }
  let metric: FedHealthRow['metric'];
  if (opts.metric) {
    const m = /^([\w.-]+)=(-?[\d.]+|null)(?:\/(-?[\d.]+))?(?:\s*(\S+))?$/u.exec(opts.metric.trim());
    if (!m) { console.error('fed health post: --metric name=value[/target][ unit]'); return 2; }
    metric = { name: m[1]!, value: m[2] === 'null' ? null : Number(m[2]), ...(m[3] ? { target: Number(m[3]) } : {}), ...(m[4] ? { unit: m[4] } : {}) };
  }
  const dueMs = opts.due ? (/^\d+\s*[mhd]$/u.test(opts.due) ? now.getTime() + parseSinceMs(opts.due, 0) : Date.parse(opts.due)) : Number.NaN;
  if (opts.due && !Number.isFinite(dueMs)) { console.error('fed health post: --due ISO or 30m/2h'); return 2; }
  try {
    const { postFedHealth } = require('../kit/fed-health-ledger/live.js') as typeof import('../kit/fed-health-ledger/live.js');
    const r = postFedHealth(stateRoot, {
      kind: kind as FedHealthKind, from: opts.from, subject: opts.subject, body: opts.body,
      ...(opts.to ? { to: opts.to } : {}), ...(opts.class ? { class: opts.class } : {}),
      ...(opts.severity ? { severity: opts.severity.toUpperCase() as FedHealthSeverity } : {}),
      ...(opts.owner ? { owner: opts.owner } : {}), ...(Number.isFinite(dueMs) ? { due: new Date(dueMs) } : {}),
      ...(opts.parent ? { parent: opts.parent } : {}),
      ...(opts.verdict === 'pass' || opts.verdict === 'fail' || opts.verdict === 'pending' ? { verdict: opts.verdict } : {}),
      ...(metric ? { metric } : {}), ...(opts.ref?.length ? { refs: opts.ref } : {}), ...(opts.id ? { id: opts.id.slice(0, 300) } : {}),
    }, now);
    if (opts.json) console.log(JSON.stringify(r));
    else console.log(`${r.fresh ? '✅' : '↺ 이미 있음'} ${r.row.id}${r.mailId !== null ? ` · 우편 #${r.mailId} → ${r.row.to}` : ''}`);
    return 0;
  } catch (e) { console.error(`fed health post: ${e instanceof Error ? e.message : String(e)}`); return 2; }
}

export async function runFedHealthTelegramCli(opts: { dryRun?: boolean }, stateRoot = effectiveInstanceRoot(), now = new Date()): Promise<number> {
  const policy = readFedHealthPolicy();
  if (!policy) { console.error('fed health: policy unreadable'); return 1; }
  const { sendFedHealthTelegram } = await import('../kit/fed-health-ledger/live.js');
  const r = await sendFedHealthTelegram(stateRoot, now, policy, opts.dryRun ? { send: async (text) => { console.log(text); return false; } } : {});
  console.log(`telegram: ${r.sent ? `sent ${r.count}` : opts.dryRun && r.why === 'telegram send failed' ? `dry-run (보내지 않음 · ${r.count})` : r.why}`);
  return 0;
}
