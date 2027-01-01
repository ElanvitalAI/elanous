import { useState } from 'react';
import type { GraphRunFeedSummaryWire } from '../../nexus/client';

const STEPS = ['findings', 'tested', 'breaks', 'unsteady'] as const;

/** Run-feed order is newest first; only measured readings count as trend points. */
export function QualityBoard({ runs, unreadable = 0 }: { runs: readonly GraphRunFeedSummaryWire[]; unreadable?: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const qualityRuns = runs.filter(run => run.quality);
  const latest = qualityRuns[0];
  if (!latest) return unreadable > 0 ? <p role="alert">Some run records could not be read.</p> : null;
  const result = latest.quality!.result;
  return <section aria-label="quality@1" data-testid="quality-board" className="border-b border-border px-3 py-2 text-xs">
    <strong>quality@1</strong> <span>Latest: {latest.runId}</span>
    {unreadable > 0 && <p role="alert">Some run records could not be read; trends are incomplete.</p>}
    {!result ? <p role="alert">Quality result could not be read.</p> : <>
      <p>{result.verdict}: {result.why}</p>
      <div className="flex flex-wrap gap-4">
        {STEPS.map(step => {
          const reading = result.steps[step];
          const points = qualityRuns.slice().reverse().flatMap(run => {
            const r = run.quality?.result?.steps[step];
            return r && r.status !== 'unmeasured' ? [r] : [];
          });
          return <div key={step} data-testid={`quality-trend-${step}`}>
            <strong>{step}</strong>{' '}
            {reading.status === 'bad'
              ? <button type="button" className="text-error" onClick={() => setOpen(open === step ? null : step)}>{reading.status}</button>
              : <span>{reading.status}</span>}
            {open === step && <p role="status">{reading.why || 'No diagnostic recorded.'}</p>}
            {reading.status !== 'bad' && <p>{reading.why}</p>}
            <p>Trend: {points.length ? points.map(p => `${p.status}${p.n === undefined ? '' : ` (${p.n})`}`).join(' → ') : 'No measured points'}</p>
            {points.length < 10 && <p>Fewer than ten points ({points.length}).</p>}
          </div>;
        })}
      </div>
    </>}
  </section>;
}
