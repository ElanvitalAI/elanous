'use client';

import { OfficeView } from './OfficeView';
import type { OfficeDataSource } from '../../lib/office-data';
import { FleetView } from './FleetView';
import { Button } from '../ui/button';
import { useWords, type Words } from '../../lib/screen-words';
import { RtcuReplayView } from './RtcuReplayView';
import type { OutputCard } from '@/lib/output-card';
import type { DaemonClient } from '@/lib/daemon-client';
import type { FleetViewModel } from '../../../../../src/domains/fleet-view';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  emptyViewTabState,
  formatViewOpenError,
  graphRunFromLedger,
  isGraphRunLedgerFixture,
  isGraphRunView,
  openViewTab,
  stockView,
  viewOpenErrors,
  viewTabKey,
  type GraphNodeState,
  type GraphRunLedgerFixture,
  type GraphRunNode,
  type GraphRunView as GraphRunViewModel,
  type ViewOpen,
  type ViewTabState,
} from '../../../../../src/domains/view-contract';

export interface GraphNodeTone {
  color: string;
  label: string;
  badgeClass: string;
  cardClass: string;
}

/** Per-state colors aligned with workflow run-status-helpers STATUS_TONE. */
export const GRAPH_NODE_TONE: Readonly<Record<GraphNodeState, GraphNodeTone>> = {
  done: {
    color: '#22c55e',
    label: 'Done',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    cardClass: 'border-emerald-500/35 bg-emerald-500/5',
  },
  running: {
    color: '#3b82f6',
    label: 'Running',
    badgeClass: 'border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300',
    cardClass: 'border-blue-500/50 bg-blue-500/10',
  },
  failed: {
    color: '#ef4444',
    label: 'Failed',
    badgeClass: 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300',
    cardClass: 'border-red-500/45 bg-red-500/10',
  },
  skipped: {
    color: '#9ca3af',
    label: 'Skipped',
    badgeClass: 'border-zinc-400/40 bg-zinc-500/10 text-zinc-600 dark:text-zinc-400',
    cardClass: 'border-zinc-400/30 bg-zinc-500/5',
  },
  waiting: {
    color: '#64748b',
    label: 'Waiting',
    badgeClass: 'border-slate-400/35 bg-slate-500/10 text-slate-600 dark:text-slate-400',
    cardClass: 'border-slate-400/30 bg-slate-500/5',
  },
};

export type GraphRunInput = GraphRunViewModel | GraphRunLedgerFixture | null | undefined;

export interface GraphRunViewProps {
  open: unknown;
  run?: GraphRunInput;
  onOpenLog?: (node: GraphRunNode) => void;
  onSelectNode?: (node: GraphRunNode) => void;
}

function singleLine(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').trim();
}

function normalizeRun(run: unknown): GraphRunViewModel | null {
  if (isGraphRunView(run)) return run;
  if (isGraphRunLedgerFixture(run)) return graphRunFromLedger(run);
  return null;
}

function tabLabelFor(open: ViewOpen, t: Words): string {
  if (open.view === 'rtcu-replay') return `${t('View process')} · ${String(open.params.run)}`;
  if (open.view === 'fleet') return t(chatCardLabel('view.fleet.title'));
  if (open.view === 'stock') return `${t('Stock')} · ${String(open.params.tickers)}`;
  const runId = open.params.runId ?? open.params.run ?? '';
  const graph = open.params.graph ?? '';
  const suffix = [graph, runId].filter(Boolean).join(' · ');
  return suffix ? `${t('Graph run')} · ${suffix}` : t('Graph run');
}

function ErrorLine({ message }: { message: string }): ReactElement {
  const t = useWords();
  return (
    <div
      role="alert"
      data-view-tab-error=""
      className="text-sm text-destructive"
    >
      {t(singleLine(message))}
    </div>
  );
}

/** view@1 `graph-run` center tab renderer — nodes, edges, state colors, current highlight, and single-line errors. */
export function GraphRunView({ open, run, onOpenLog, onSelectNode }: GraphRunViewProps): ReactElement {
  const t = useWords();
  const errors = viewOpenErrors(open);
  if (errors.length > 0) {
    return <ErrorLine message={formatViewOpenError(errors)} />;
  }
  const viewOpen = open as ViewOpen;
  if (viewOpen.view !== 'graph-run') {
    return <ErrorLine message={formatViewOpenError([`opens.view: expected graph-run, got ${viewOpen.view}`])} />;
  }
  const model = normalizeRun(run);
  if (!model) {
    return <ErrorLine message="Cannot render graph-run: run ledger data is missing or malformed" />;
  }

  const tabKey = viewTabKey(viewOpen);
  const currentSet = new Set(model.current);
  const runningCount = model.nodes.filter((n) => n.state === 'running').length;
  const failedCount = model.nodes.filter((n) => n.state === 'failed').length;

  return (
    <section
      data-view-kind="graph-run"
      data-view-tab-key={tabKey}
      aria-label={`${t('Graph run')} ${model.graph} ${model.run}`}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-sm font-semibold">
            {model.graph} · {model.run}
          </h2>
          {model.mode && (
            <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {model.mode}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-graph-run-summary="">
          <span>
            {model.progress.done}/{model.progress.total} {t('done')}
          </span>
          {runningCount > 0 && <span className="font-medium text-blue-600 dark:text-blue-400">{runningCount} {t('running')}</span>}
          {failedCount > 0 && <span className="font-medium text-red-600 dark:text-red-400">{failedCount} {t('failed')}</span>}
          {model.current.length > 0 && (
            <span data-graph-run-current={model.current.join(',')} className="rounded bg-blue-500/15 px-1.5 py-0.5 font-semibold text-blue-700 dark:text-blue-300">
              {t('Now:')} {model.current.join(', ')}
            </span>
          )}
        </div>
      </header>

      {model.edges.length > 0 && (
        <div data-graph-run-edges="" className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          {model.edges.map(([from, to]) => (
            <span
              key={`${from}->${to}`}
              data-graph-edge={`${from}->${to}`}
              className="rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono"
            >
              {from} → {to}
            </span>
          ))}
        </div>
      )}

      <ol data-graph-run-nodes="" className="grid gap-2 sm:grid-cols-2">
        {model.nodes.map((node) => {
          const tone = GRAPH_NODE_TONE[node.state] ?? GRAPH_NODE_TONE.waiting;
          const isCurrent = currentSet.has(node.id);
          return (
            <li
              key={node.id}
              data-graph-node={node.id}
              data-node-state={node.state}
              data-node-color={tone.color}
              data-node-current={isCurrent ? 'true' : 'false'}
              aria-current={isCurrent ? 'step' : undefined}
              className={`flex flex-col gap-1.5 rounded-md border p-3 transition-colors ${tone.cardClass} ${
                isCurrent ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-background' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    data-node-dot=""
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tone.color }}
                  />
                  {onSelectNode ? (
                    <button
                      type="button"
                      onClick={() => onSelectNode(node)}
                      className="truncate text-left text-xs font-semibold hover:underline"
                    >
                      {node.id}
                    </button>
                  ) : (
                    <span className="truncate text-xs font-semibold">{node.id}</span>
                  )}
                  {node.group && (
                    <span className="text-[11px] text-muted-foreground">{node.group}</span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {isCurrent && (
                    <span
                      data-node-current-badge=""
                      className="rounded bg-blue-600 px-1.5 py-0.5 text-[11px] font-semibold text-white"
                    >
                      {t('Now')}
                    </span>
                  )}
                  <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${tone.badgeClass}`}>
                    {t(tone.label)}
                  </span>
                </div>
              </div>

              {(node.lastLine || node.durationMin !== undefined || node.expectMin !== undefined) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  {node.lastLine && <span className="truncate">{singleLine(node.lastLine)}</span>}
                  {(node.durationMin !== undefined || node.expectMin !== undefined) && (
                    <span className="shrink-0 font-mono">
                      {node.durationMin !== undefined ? `${t('{count} min', { count: node.durationMin })}` : ''}
                      {node.durationMin !== undefined && node.expectMin !== undefined ? ' / ' : ''}
                      {node.expectMin !== undefined ? t('about {count} min', { count: node.expectMin }) : ''}
                    </span>
                  )}
                </div>
              )}

              {node.state === 'failed' && node.logRef && (
                <div className="pt-0.5">
                  <button
                    type="button"
                    data-node-log-ref={node.logRef}
                    onClick={() => onOpenLog?.(node)}
                    className="rounded border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-500/20 dark:text-red-300"
                  >
                    {t('Open log')}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export interface GraphRunTabPanelProps {
  officeSource?: OfficeDataSource;
  resolveFleet?: (open: ViewOpen) => FleetViewModel | null;
  resolveReplay?: (open: ViewOpen) => OutputCard | null;
  onCloseReplay?: () => void;
  fleetClient?: Pick<DaemonClient, 'fetchJson'>;
  onFleetCapsuleStopped?: (id: string) => void;
  /** Raw chronological OHLCV supplied by the selected market adapter. */
  resolveStock?: (open: ViewOpen) => unknown;
  /** Sequence of card `open` payloads applied to the center tab strip (same viewTabKey focuses the existing tab). */
  requests: readonly unknown[];
  resolveRun: (open: ViewOpen) => GraphRunInput;
  onOpenLog?: (node: GraphRunNode) => void;
  onSelectNode?: (node: GraphRunNode) => void;
}

function reduceRequests(requests: readonly unknown[]): { tabState: ViewTabState; lastError: string | null } {
  let tabState = emptyViewTabState();
  let lastError: string | null = null;
  for (const req of requests) {
    const res = openViewTab(tabState, req);
    tabState = res.state;
    lastError = res.ok ? null : res.errorLine;
  }
  return { tabState, lastError };
}

/** Center tab host for `view@1` graph-run tabs: deduplicates by `viewTabKey` and renders the active tab. */
export function GraphRunTabPanel({ requests, resolveRun, resolveStock, resolveFleet, resolveReplay, onCloseReplay, fleetClient, onFleetCapsuleStopped, officeSource, onOpenLog, onSelectNode }: GraphRunTabPanelProps): ReactElement {
  const t = useWords();
  const { tabState, lastError } = reduceRequests(requests);
  const [selectedKey, setSelectedKey] = useState<string | null>(tabState.activeKey);

  useEffect(() => {
    setSelectedKey(tabState.activeKey);
  }, [tabState.activeKey]);

  const activeKey = tabState.tabs.some((tab) => tab.key === selectedKey) ? selectedKey : tabState.activeKey;
  const activeTab = tabState.tabs.find((tab) => tab.key === activeKey) ?? null;

  return (
    <div data-view-tab-panel="" className="flex flex-col gap-3">
      {tabState.tabs.length > 0 && (
        <div role="tablist" aria-label={t('Open views')} data-view-tab-strip="" className={tabState.tabs.length > 1 ? 'flex flex-wrap gap-1 border-b border-border pb-1.5' : 'hidden'}>
          {tabState.tabs.map((tab) => {
            const selected = tab.key === activeKey;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-view-tab={tab.key}
                aria-selected={selected}
                onClick={() => setSelectedKey(tab.key)}
                className={`h-8 rounded-lg px-3 text-[13px] font-medium transition-colors ${
                  selected
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {tab.open.view === 'office' ? t(chatCardLabel('view.office.title')) : tabLabelFor(tab.open, t)}
              </button>
            );
          })}
        </div>
      )}

      {lastError && <ErrorLine message={lastError} />}

      {activeTab && (activeTab.open.view === 'office' ? (officeSource ? <OfficeView source={officeSource} /> : <ErrorLine message={chatCardLabel('view.office.loadError')} />) : activeTab.open.view === 'rtcu-replay' ? (() => {
        const card = resolveReplay?.(activeTab.open);
        return card ? <RtcuReplayView key={activeTab.key} card={card} open={activeTab.open} onClose={onCloseReplay ?? (() => {})} hosted /> : <ErrorLine message="Replay unavailable" />;
      })() : activeTab.open.view === 'fleet' ? (() => {
        const model = resolveFleet?.(activeTab.open);
        return model ? <FleetView model={model} client={fleetClient} onStopped={onFleetCapsuleStopped} /> : <ErrorLine message={chatCardLabel('view.fleet.unavailable')} />;
      })() : activeTab.open.view === 'stock' ? (() => {
        const result = stockView(resolveStock?.(activeTab.open));
        if (!result.ok) return <ErrorLine message={result.error} />;
        const { ma20, ma60, ma120, bb, rsi14, macd } = result.indicators;
        const values = { ma20, ma60, ma120, bbMiddle: bb.middle, bbUpper: bb.upper, bbLower: bb.lower, rsi14, macd: macd.line, macdSignal: macd.signal, macdHistogram: macd.histogram };
        return <section data-view-kind="stock" aria-label={`${t('Stock')} ${String(activeTab.open.params.tickers)}`}>
          {Object.entries(values).map(([name, value]) => <div key={name} data-stock-indicator={name}>{name}: {value.value === null ? value.reason : value.value.toFixed(4)}</div>)}
        </section>;
      })() : (
        <GraphRunView
          open={activeTab.open}
          run={resolveRun(activeTab.open)}
          onOpenLog={onOpenLog}
          onSelectNode={onSelectNode}
        />
      ))}
    </div>
  );
}

/** Open a stock view with provider-neutral daily OHLCV supplied as a JSON file. */
export function StockViewLauncher(): ReactElement {
  const t = useWords();
  const [open, setOpen] = useState(false);
  const [ticker, setTicker] = useState('');
  const [bars, setBars] = useState<unknown>(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const generation = useRef(0);
  return <div className="space-y-4">
    <Button type="button" variant="outline" onClick={() => setOpen(!open)} aria-expanded={open}>{t('Stock indicators')}</Button>
    {open && <section aria-label={t('Stock indicators')} className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
      <label className="block space-y-1">{t('Symbol')} <input className="block h-8 rounded-lg border border-input bg-card px-2.5" value={ticker} onChange={e => { generation.current++; setTicker(e.target.value); setBars(null); setLoaded(false); setError(''); }} /></label>
      <label className="block space-y-1">{t('Daily prices (OHLCV JSON file)')} <input className="block" type="file" accept="application/json,.json" onChange={async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        const current = ++generation.current;
        setBars(null); setLoaded(false); setError('');
        try {
          const data: unknown = JSON.parse(await file.text());
          if (current !== generation.current) return;
          setBars(Array.isArray(data) ? data : (data && typeof data === 'object' && 'bars' in data ? data.bars : data));
          setLoaded(true); setError('');
        } catch { if (current === generation.current) { setBars(null); setLoaded(false); setError(t('This file cannot be read. Choose a JSON file of daily prices.')); } }
      }} /></label>
      {error && <ErrorLine message={error} />}
      {loaded && ticker.trim() && <GraphRunTabPanel requests={[{ view: 'stock', params: { tickers: [ticker.trim()] } }]} resolveRun={() => null} resolveStock={() => bars} />}
    </section>}
  </div>;
}
