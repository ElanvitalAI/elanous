'use client';

import { useEffect, useState } from 'react';
import type { WeavePlayClient } from '../../lib/weave-play-api';

const axes = ['findings', 'tested', 'breaks', 'unsteady'] as const;
type Axis = typeof axes[number];
type Step = { status: 'good' | 'bad' | 'unmeasured'; why: string; n?: number };
type Result = { verdict: string; why: string; steps: Record<Axis, Step> };
type Entry = { node: string; result: Result | null };

function parseResult(value: unknown): Result | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  if (typeof r.verdict !== 'string' || typeof r.why !== 'string' || !r.steps || typeof r.steps !== 'object') return null;
  const steps = r.steps as Record<string, unknown>;
  for (const axis of axes) {
    const s = steps[axis] as Record<string, unknown> | undefined;
    if (!s || !['good', 'bad', 'unmeasured'].includes(String(s.status)) || typeof s.why !== 'string' ||
        (s.n !== undefined && (typeof s.n !== 'number' || !Number.isFinite(s.n)))) return null;
  }
  return r as unknown as Result;
}

/** Reads the same persisted run feed as the canvas overlay, never the simulated Play outputs. */
export function WeaveQualityBoard({ client, graphId }: { client: WeavePlayClient; graphId: string }) {
  const [state, setState] = useState<{ runs: Entry[][]; error: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    if (!client.getGraphRunFeed || !client.getGraphRunFeedRun) return () => { live = false; };
    const list = client.getGraphRunFeed;
    const get = client.getGraphRunFeedRun;
    void (async () => {
      try {
        const feed = await list(graphId);
        if (feed.unreadable) throw new Error('Some run records could not be read');
        const results = await Promise.all(feed.runs.map(async run => {
          const { ledger } = await get(graphId, run.runId);
          return (ledger.quality ?? []).map(row => ({ node: row.node, result: parseResult(row.result) }));
        }));
        if (live) setState({ runs: results, error: false });
      } catch {
        if (live) setState({ runs: [], error: true });
      }
    })();
    return () => { live = false; };
  }, [client, graphId]);
  if (!client.getGraphRunFeed || !client.getGraphRunFeedRun) return null;
  if (!state) return <p data-el="weave.quality.loading">Loading quality results…</p>;
  if (state.error) return <p role="alert" data-el="weave.quality.error">Quality results could not be read. Try again later.</p>;
  const latest = state.runs.flat().at(0);
  if (!latest) return null;
  if (!latest.result) return <section data-el="weave.quality"><h3>quality@1 · {latest.node}</h3><p>Latest result is unavailable.</p></section>;
  const history = state.runs.map(run => run.find(entry => entry.node === latest.node)?.result).filter((r): r is Result => !!r);
  return <section data-el="weave.quality" aria-label="Quality results">
    <h3>quality@1 · {latest.node}</h3>
    <p data-el="weave.quality.verdict">{latest.result.verdict} · {latest.result.why}</p>
    {axes.map(axis => {
      const step = latest.result!.steps[axis];
      const points = [...history].reverse().map(result => result.steps[axis]);
      return <div key={axis} data-el={`weave.quality.${axis}`}>
        <strong>{axis}</strong>: {step.status} · {step.why}{step.n !== undefined ? ` (${step.n})` : ''}
        <div data-el={`weave.quality.${axis}.trend`}>Trend: {points.map(point => point.n !== undefined ? `${point.status} (${point.n})` : point.status).join(' → ')}
          {points.length < 10 && ` · Fewer than ten points (${points.length})`}</div>
      </div>;
    })}
  </section>;
}
