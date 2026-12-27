/** Durable relay report delivery; no request is sent until explicitly started. */
import { debug } from '../debug/log.js';
import type { RelayTrafficLedger } from './relay-traffic-ledger.js';
import type { RelayUsageReceipt } from './relay-usage-report-contract.js';

export function startRelayUsageReporter(options: {
  readonly nexusUrl: string;
  readonly credential: string;
  readonly ledger: Pick<RelayTrafficLedger, 'pendingReports' | 'acknowledgeReport' | 'quarantineReport' | 'markNearDelivered'>;
  readonly fetcher?: typeof fetch;
  readonly canNotifyNear?: (memberId: string) => boolean;
  readonly onNearClaimed?: (memberId: string, month: string) => void;
}) {
  const base = new URL(options.nexusUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw new Error('relay usage server must be an HTTPS origin');
  if (!/^eru_[A-Za-z0-9_-]{32,128}$/.test(options.credential)) throw new Error('invalid relay usage credential');
  const endpoint = new URL('/v1/internal/relay-usage', base);
  const fetcher = options.fetcher ?? fetch;
  let running = false;
  let stopped = false;
  let failed = false;
  const flush = async () => {
    if (running || stopped) return;
    running = true;
    try {
      // Bound each flush so reporting cannot monopolize the relay event loop.
      for (const report of options.ledger.pendingReports(128)) {
        if (stopped) break;
        const { nearRequested, ...payload } = report;
        const response = await fetcher(endpoint, {
          method: 'POST', headers: { authorization: `Bearer ${options.credential}`, 'content-type': 'application/json', ...(nearRequested ? { 'x-elanous-relay-near': '1' } : {}) },
          body: JSON.stringify(payload), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3_000),
        });
        if (response.status === 400 || response.status === 422) {
          options.ledger.quarantineReport(report.sequence);
          debug.log('relay.traffic', 'report-quarantined', { sequence: report.sequence, status: response.status });
          continue;
        }
        if (response.status === 404 && nearRequested && (!options.canNotifyNear || options.canNotifyNear(report.memberId))) {
          // A server without the reporting door cannot coordinate the notice; keep the bytes queued.
          if (options.ledger.markNearDelivered(report.memberId, report.month)) options.onNearClaimed?.(report.memberId, report.month);
        }
        if (!response.ok) throw new Error('relay usage report rejected');
        const length = Number(response.headers.get('content-length') ?? 0);
        if (!Number.isFinite(length) || length > 1024) throw new Error('relay usage receipt too large');
        const reader = response.body?.getReader();
        if (!reader) throw new Error('relay usage receipt missing');
        const parts: Uint8Array[] = [];
        let size = 0;
        try {
          // The response is untrusted until its entire bounded body is read.
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 1024) { await reader.cancel(); throw new Error('relay usage receipt too large'); }
            parts.push(part.value);
          }
        } finally { reader.releaseLock(); }
        const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid relay usage receipt');
        const receipt = value as RelayUsageReceipt;
        if (receipt.month !== report.month || !Number.isSafeInteger(receipt.totalBytes) || receipt.totalBytes < 0 ||
            (receipt.nearClaimed !== undefined && typeof receipt.nearClaimed !== 'boolean'))
          throw new Error('invalid relay usage receipt');
        if (nearRequested && receipt.nearClaimed !== false && !options.onNearClaimed)
          throw new Error('relay notice handler unavailable');
        // Nobody of this member is connected to be told. Its report is sent again later; the others go on.
        if (nearRequested && receipt.nearClaimed !== false && options.canNotifyNear && !options.canNotifyNear(report.memberId)) continue;
        // Older report servers ignore the header and return no claim field.
        if (nearRequested && receipt.nearClaimed !== false && options.ledger.markNearDelivered(report.memberId, report.month))
          options.onNearClaimed?.(report.memberId, report.month);
        options.ledger.acknowledgeReport(report.sequence, receipt);
      }
      failed = false;
    } catch {
      if (!failed) debug.log('relay.traffic', 'report-unavailable', {});
      failed = true;
    } finally { running = false; }
  };
  // Retry durable unsent reports after outages and pick up newly recorded bytes.
  const timer = setInterval(() => { void flush(); }, 1_000);
  timer.unref?.();
  void flush();
  return { flush, stop() { stopped = true; clearInterval(timer); } };
}
