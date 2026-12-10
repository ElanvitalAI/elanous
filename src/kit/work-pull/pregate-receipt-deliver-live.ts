// kit/work-pull/pregate-receipt-deliver-live — the live door of HAND-PREGATE-RECEIPT-HQ-SYNC (pregate-receipt-deliver.ts):
//   push     eln work pregate-receipt --pr N --head SHA --host H --receipt-b64 <gz·b64> --summary-b64 <gz·b64>
//   collect  eln work pregate-receipt --collect [--from-host H]… [--since-min 180]   (HQ pulls over ssh · default hosts =
//            the world ledger's worker hosts — never a literal list)
//   not-delivered  eln work pregate-receipt --not-delivered --pr N --head SHA --host H [--reason R]   (the pusher gave up)
// HQ's lane = commitment/pregate-receipt-dir pregateGreenDir (ELANOUS_PREGATE_GREEN_DIR ⊕ ELANOUS_HQ_ROOT ⊕ ~/elanous-hq).
// A remote hand's `eln work …` is forwarded to HQ by its wrapper (remote-hand/cli-forward.ts), so push lands on HQ's disk.
// Exit: 0 delivered / already / collect ran · 3 refused · 2 bad arguments.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { arrivalRate, collectFromHost, deliverReceipt, diskHostPort, receiptFact, unpackB64, type DeliverResult, type ReceiptHostPort } from './pregate-receipt-deliver.js';

export interface PregateReceiptCliOpts {
  pr?: string; head?: string; host?: string; receiptB64?: string; summaryB64?: string;
  collect?: boolean; fromHost?: string[]; fromDir?: string[]; sinceMin?: string; notDelivered?: boolean; reason?: string; json?: boolean;
}

function greenDir(): string {
  const { pregateGreenDir } = require('../../commitment/pregate-receipt-dir.js') as typeof import('../../commitment/pregate-receipt-dir.js');
  return pregateGreenDir();
}

function fact(row: Record<string, unknown>): void {
  try {
    const { recordFact } = require('../../fed-state/ledger.js') as typeof import('../../fed-state/ledger.js');
    recordFact(row as Parameters<typeof recordFact>[0]);
  } catch { /* fail-open */ }
}

/** The worker host's lane dir: the same home-relative layout as HQ's (pregate.py lane_receipt_path keeps Path.home()/… on every host). */
const remoteGreen = (): string => `~/${relative(homedir(), greenDir())}`;

/** ssh port: one listing call · one read per lane missing at HQ. */
export function sshHostPort(host: string): ReceiptHostPort {
  const ssh = (cmd: string): string | null => {
    const r = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', host, cmd], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 });
    return r.status === 0 ? r.stdout : null;
  };
  return {
    lanes(sinceMin) {
      const out = ssh(`cd ${remoteGreen()} 2>/dev/null && find . -mindepth 2 -maxdepth 2 -name SUMMARY.json -mmin -${Math.max(1, Math.floor(sinceMin))} | cut -d/ -f2`);
      return (out ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
    },
    read(lane) {
      if (!/^[\w.-]+$/.test(lane)) return null;
      const out = ssh(`cd ${remoteGreen()}/${lane} && base64 < receipt.json | tr -d '\\n' && echo && base64 < SUMMARY.json | tr -d '\\n'`);
      if (!out) return null;
      const [r, s] = out.split('\n');
      if (!r || !s) return null;
      return { receipt: Buffer.from(r, 'base64'), summary: Buffer.from(s, 'base64') };
    },
  };
}

function defaultHosts(): string[] {
  try {
    const { workerHosts } = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js');
    return workerHosts();
  } catch { return []; }
}

/** RECEIPT-WRITE-IDENTITY: a lane that arrived at HQ (push · collect) becomes one `pregate` row in HQ's receipt ledger, its identity
 *  as the remote pregate recorded it (pregate.py patchIdVerbatim) or measured here by the one door — the receipt bytes stay as sent
 *  (SUMMARY.receiptSha256 binds them). Fail-open: a refused row never refuses the receipt. */
function ledgerRowFor(lane: string): string | undefined {
  try {
    const { pregateIdentityWriter } = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
    const { HQ_REPO_DIR } = require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js');
    const { gitAt } = require('../../git-fs/smart-run.js') as typeof import('../../git-fs/smart-run.js');
    const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
    return pregateIdentityWriter(effectiveInstanceRoot(), gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 })).ledgerRow?.(join(greenDir(), lane));
  } catch (e) { return `ledger-row error: ${String(e).slice(0, 120)}`; }
}

const line = (r: DeliverResult): string => `PREGATE_RECEIPT ${r.state} lane=${r.lane || '-'}${r.reason ? ` reason=${r.reason}` : ''}`;

export async function runPregateReceiptCli(opts: PregateReceiptCliOpts): Promise<number> {
  const dir = greenDir();
  if (opts.collect) {
    // RECEIPT-WRITE-IDENTITY: `--from-dir` = a host root mounted on this disk (diskHostPort) — the same collect, without ssh.
    const sources: Array<{ name: string; port: ReceiptHostPort }> = opts.fromDir?.length
      ? opts.fromDir.map((d) => ({ name: `dir:${d}`, port: diskHostPort(d) }))
      : (opts.fromHost?.length ? opts.fromHost : defaultHosts()).map((h) => ({ name: h, port: sshHostPort(h) }));
    const hosts = sources.map((s) => s.name);
    const since = Number(opts.sinceMin ?? 180) || 180;
    const all: string[] = [];
    const rows: Array<DeliverResult & { from: string }> = [];
    for (const { name: h, port } of sources) {
      const { lanes, results } = collectFromHost(dir, port, since);
      all.push(...lanes);
      for (const r of results) {
        rows.push({ ...r, from: h });
        // delivered ⊕ already: a ledger put that failed on the first delivery is retried by the next one (the put folds twins)
        if (r.state !== 'refused') ledgerRowFor(r.lane);
        if (r.state !== 'already') {
          const m = /^(\d+)-([0-9a-f]{12})-(.+)$/.exec(r.lane);
          if (m) fact(receiptFact({ state: r.state, pr: Number(m[1]), head: m[2]!, host: m[3]!, lane: r.lane, via: `collect:${h}`, ...(r.reason ? { reason: r.reason } : {}) }));
        }
      }
    }
    // KPI after the carry: what share of the hand hosts' PASS lanes HQ now holds (and what it held before — delivered = carried now).
    const after = arrivalRate(all, (l) => existsSync(join(dir, l, 'SUMMARY.json')));
    const delivered = rows.filter((r) => r.state === 'delivered').length;
    const before = after.pass ? (after.atHq - delivered) / after.pass : null;
    const out = { hosts, sinceMin: since, pass: after.pass, atHqBefore: before, atHqAfter: after.rate, delivered, refused: rows.filter((r) => r.state === 'refused').map((r) => `${r.from}:${r.lane}:${r.reason}`) };
    if (opts.json) console.log(JSON.stringify(out));
    else {
      for (const r of rows) if (r.state !== 'already') console.log(`${line(r)} from=${r.from}`);
      const pct = (v: number | null): string => (v === null ? '-' : `${Math.round(v * 100)}%`);
      console.log(`PREGATE_RECEIPT_KPI 손 PASS HQ 도착률 ${pct(before)} → ${pct(after.rate)} (${after.atHq}/${after.pass} · ${since}m · hosts ${hosts.length}) delivered=${delivered} refused=${out.refused.length}`);
    }
    return 0;
  }
  const pr = Number(opts.pr);
  const head = (opts.head ?? '').trim();
  const host = (opts.host ?? '').trim();
  if (!(pr > 0) || !/^[0-9a-f]{40}$/.test(head) || !host) { console.error('work pregate-receipt: --pr <N> --head <40-hex> --host <host> are required (or --collect)'); return 2; }
  if (opts.notDelivered) {
    fact(receiptFact({ state: 'not-delivered', pr, head, host, lane: `${pr}-${head.slice(0, 12)}-${host}`, via: 'push', reason: (opts.reason ?? 'push-failed').slice(0, 120) }));
    console.log(`PREGATE_RECEIPT not-delivered lane=${pr}-${head.slice(0, 12)}-${host} recorded`);
    return 0;
  }
  if (!opts.receiptB64 || !opts.summaryB64) { console.error('work pregate-receipt: --receipt-b64 and --summary-b64 are required for a push'); return 2; }
  let r: DeliverResult;
  try {
    r = deliverReceipt(dir, { pr, head, host, receipt: unpackB64(opts.receiptB64), summary: unpackB64(opts.summaryB64) });
  } catch (error) {
    r = { state: 'refused', lane: `${pr}-${head.slice(0, 12)}-${host}`, reason: `decode-${error instanceof Error ? error.name : 'error'}` };
  }
  if (r.state !== 'already') fact(receiptFact({ state: r.state, pr, head, host, lane: r.lane, via: 'push', ...(r.reason ? { reason: r.reason } : {}) }));
  const ledgerRow = r.state !== 'refused' ? ledgerRowFor(r.lane) : undefined;   // already = a retry chance for a failed first put
  console.log(opts.json ? JSON.stringify({ ...r, ...(ledgerRow ? { ledgerRow } : {}) }) : `${line(r)}${ledgerRow ? ` ${ledgerRow}` : ''}`);
  return r.state === 'refused' ? 3 : 0;
}
