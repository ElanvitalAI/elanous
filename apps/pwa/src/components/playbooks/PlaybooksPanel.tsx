'use client';

import { useEffect, useMemo, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import {
  listPlaybookRuns, playbookShotPath, readPlaybookRun, readPlaybooks, readNightlySummary, startPlaybook, stopPlaybookRun,
  type NightlySummary, type MachineRow, type PlaybookRow, type PlaybooksResponse, type RunDetail, type RunRow, type StepRow,
} from '@/lib/playbooks-api';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { PairView } from './PairView';

type Props = { client: Pick<DaemonClient, 'fetchResponse'>; onAvailable: (available: boolean) => void; visible: boolean };

const titleFor = (title: PlaybookRow['title'], korean: boolean): string =>
  typeof title === 'string' ? title : (korean ? title.ko : title.en);
const valueText = (value: unknown): string => typeof value === 'string' ? value : value === undefined ? '—' : JSON.stringify(value);
const isRunning = (state: RunRow['state']): boolean => state === 'queued' || state === 'running';

function RunState({ state, t }: { state: RunRow['state']; t: ReturnType<typeof useWords> }) {
  const label = state === 'not-measured' ? t('Not measured') : state === 'wrong' ? t('Wrong') : state === 'ok' ? t('Good') : state;
  const tone = state === 'not-measured' ? 'border-border text-muted-foreground' : state === 'wrong' || state === 'lost' ? 'border-destructive/40 text-destructive' : 'border-border';
  return <span data-playbook-state={state} className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', tone)}>{label}</span>;
}

function Shot({ client, runId, name, t }: { client: Props['client']; runId: string; name: string; t: ReturnType<typeof useWords> }) {
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void client.fetchResponse(playbookShotPath(runId, name)).then(async (response) => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (live && typeof URL !== 'undefined' && URL.createObjectURL) setSrc(URL.createObjectURL(blob));
    }).catch(() => undefined);
    return () => { live = false; if (src && typeof URL !== 'undefined') URL.revokeObjectURL(src); };
  }, [client, runId, name]); // eslint-disable-line react-hooks/exhaustive-deps
  const image = src ?? playbookShotPath(runId, name);
  return <button type="button" className="block max-w-full text-left" aria-label={t('Open picture {name}', { name })} onClick={() => setOpen((value) => !value)}>
    <img src={image} alt={t('Picture {name}', { name })} className={cn('max-h-40 max-w-full rounded-md border border-border object-contain', open && 'max-h-[min(70vh,720px)] w-full')} />
  </button>;
}

function StepCard({ client, runId, step, playbook, expanded, onToggle, t }: {
  client: Props['client']; runId: string; step: StepRow; playbook: PlaybookRow | undefined; expanded: boolean; onToggle: () => void; t: ReturnType<typeof useWords>;
}) {
  const says = playbook?.steps.find((candidate) => candidate.id === step.id)?.says ?? step.id;
  const wrong = step.state === 'wrong';
  const measured = step.state !== 'not-measured';
  return <li className={cn('rounded-lg border p-3', wrong && 'border-destructive/50', step.state === 'not-measured' && 'bg-muted/40')}>
    <button type="button" className="flex min-h-11 w-full items-start justify-between gap-3 text-left" aria-expanded={expanded} onClick={onToggle}>
      <span className="min-w-0"><span className="font-medium">{says}</span><span className="ml-2 text-xs text-muted-foreground">{step.id}{measured ? ` · ${step.seconds.toFixed(1)}s` : ''}</span></span>
      <RunState state={step.state} t={t} />
    </button>
    {expanded && <div className="mt-3 space-y-2 text-sm">
      {wrong && <div className="grid gap-2 sm:grid-cols-3"><div><p className="text-xs font-semibold text-muted-foreground">{t('Expected')}</p><p className="break-words">{valueText(step.expected)}</p></div><div><p className="text-xs font-semibold text-muted-foreground">{t('Seen')}</p><p className="break-words">{valueText(step.seen)}</p></div><div><p className="text-xs font-semibold text-muted-foreground">{t('Picture')}</p>{step.shot ? <Shot client={client} runId={runId} name={step.shot} t={t} /> : <p className="text-sm text-muted-foreground">—</p>}</div></div>}
      {!wrong && step.shot && <Shot client={client} runId={runId} name={step.shot} t={t} />}
      {!measured && <p className="text-muted-foreground">{t('Not measured')}: {step.says || t('Reason not recorded.')}</p>}
    </div>}
  </li>;
}

function VirtualLog({ lines, live, t }: { lines: string[]; live: boolean; t: ReturnType<typeof useWords> }) {
  const [scrollTop, setScrollTop] = useState(0);
  const lineHeight = 20, viewport = 256, overscan = 8;
  const first = Math.max(0, Math.floor(scrollTop / lineHeight) - overscan);
  const last = Math.min(lines.length, Math.ceil((scrollTop + viewport) / lineHeight) + overscan);
  return <div role="log" aria-label={t('Live log')} aria-live={live ? 'polite' : undefined} className="max-h-64 overflow-auto" onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
    <div className="relative" style={{ height: Math.max(1, lines.length * lineHeight) }}>
      {lines.slice(first, last).map((line, index) => <div key={`${first + index}-${line}`} className="absolute left-0 min-w-full whitespace-pre px-3 font-mono text-xs leading-5" style={{ top: (first + index) * lineHeight, height: lineHeight }}>{line}</div>)}
    </div>
  </div>;
}

/** A recipe names the kinds of machine it runs on, in its own order; the list has the machines. */
export function machinesOf(playbook: Pick<PlaybookRow, 'machines'>, machines: readonly MachineRow[]): MachineRow[] {
  return playbook.machines.flatMap((kind) => machines.filter((item) => item.kind === kind || item.id === kind));
}

export function PlaybooksPanel({ client, onAvailable, visible }: Props) {
  const t = useWords(), korean = useKorean();
  const [catalog, setCatalog] = useState<PlaybooksResponse | null>(null);
  const [nightly, setNightly] = useState<NightlySummary | null>(null);
  const [nightlyError, setNightlyError] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void readNightlySummary(client).then(value => { if (live) { setNightly(value); setNightlyError(false); } }).catch(() => { if (live) { setNightly(null); setNightlyError(true); } });
    return () => { live = false; };
  }, [client, visible]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, RunDetail>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [machine, setMachine] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [compareWith, setCompareWith] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void readPlaybooks(client).then((answer) => {
      if (!live) return;
      setCatalog(answer); onAvailable(true);
      setSelectedId((current) => current && answer.playbooks.some((item) => item.id === current) ? current : answer.playbooks[0]?.id ?? null);
    }).catch(() => { if (live) { setCatalog(null); onAvailable(false); } });
    return () => { live = false; };
  }, [client, onAvailable]);

  const selected = catalog?.playbooks.find((item) => item.id === selectedId);
  const grouped = useMemo(() => {
    const groups = new Map<string, PlaybookRow[]>();
    for (const playbook of catalog?.playbooks ?? []) groups.set(playbook.area, [...(groups.get(playbook.area) ?? []), playbook]);
    return [...groups.entries()];
  }, [catalog]);
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? null;
  const detail = selectedRunId ? details[selectedRunId] : undefined;
  const lastGood = runs.find((run) => run.state === 'ok') ?? null;
  const compareDetail = compareWith ? details[compareWith] : undefined;

  const loadRuns = async (playbook = selectedId) => {
    if (!playbook) return;
    try {
      const answer = await listPlaybookRuns(client, playbook);
      setRuns(answer.runs);
      setSelectedRunId((current) => current && answer.runs.some((run) => run.id === current) ? current : answer.runs[0]?.id ?? null);
    } catch { setError(t('The runs could not be read.')); }
  };
  useEffect(() => { if (visible && catalog && selectedId) { setRuns([]); void loadRuns(selectedId); } }, [catalog, selectedId, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The whole run each time: ten steps and some dozen lines. Nothing is joined here, so nothing is drawn twice. */
  const loadDetail = async (id: string) => {
    try {
      const next = await readPlaybookRun(client, id);
      setDetails((current) => ({ ...current, [id]: next }));
      setExpanded((current) => current ?? next.run.first_wrong?.step ?? next.steps.find((step) => step.state === 'wrong')?.id ?? null);
      setRuns((current) => current.map((run) => run.id === id ? next.run : run));
    } catch { setError(t('The run could not be read.')); }
  };
  useEffect(() => {
    if (!selectedRunId) return;
    setExpanded(null);
    if (visible) void loadDetail(selectedRunId);
  }, [selectedRunId, visible]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!visible || !selectedRun || !isRunning(selectedRun.state) || typeof document === 'undefined') return;
    const tick = () => {
      if (document.hidden) return;
      void loadDetail(selectedRun.id);
    };
    const onVisibility = () => { if (!document.hidden) tick(); };
    const timer = window.setInterval(tick, 2000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisibility); };
  }, [selectedRun, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selected) return;
    const first = Object.entries(selected.inputs).reduce<Record<string, string>>((result, [key, value]) => ({ ...result, [key]: String(value.default ?? '') }), {});
    setInputs(first);
    const free = machinesOf(selected, catalog?.machines ?? []).filter((item) => item.free);
    setMachine((current) => free.some((item) => item.id === current) ? current : free[0]?.id ?? '');
  }, [selected, catalog]);

  if (!catalog) return null;
  const run = async (request: Parameters<typeof startPlaybook>[1]) => {
    setBusy(true); setError(null);
    try { const answer = await startPlaybook(client, request); await loadRuns(); setSelectedRunId(answer.run.id); }
    catch { setError(t('The playbook could not be started.')); }
    finally { setBusy(false); }
  };
  const stop = async () => {
    if (!selectedRun || typeof window !== 'undefined' && !window.confirm(t('Stop this run?'))) return;
    setBusy(true); try { await stopPlaybookRun(client, selectedRun.id); await loadDetail(selectedRun.id); } catch { setError(t('The run could not be stopped.')); } finally { setBusy(false); }
  };
  const startRequest = (commit?: string) => ({ playbook: selected?.id, machine: machine || undefined, inputs, ...(commit ? { commit } : {}) });
  return <section data-playbooks-panel="" aria-label={t('Tests')} className="mt-4 border-t border-border pt-4">
    {nightlyError && <p role="alert">Nightly results could not be read.</p>}
    {nightly && <section aria-label="Nightly changes" className="mb-4">
      <h2 className="text-sm font-semibold">Nightly changes · {nightly.night}</h2>
      {nightly.state === 'not-measured' && <p>Not measured: {nightly.reason}</p>}
      {nightly.state === 'pending' && <p>Measurement in progress.</p>}
      {nightly.state === 'measured' && <>
        {nightly.changes.length === 0 ? <p>No verdict changes.</p> : <ul>{nightly.changes.map(change => <li key={`${change.recipe}-${change.system}`}>{change.recipe} · {change.system === 'mac' ? 'macOS' : 'Windows'}: {change.before} → {change.after}</li>)}</ul>}
        {nightly.notMeasured.length > 0 && <section aria-label="Not measured"><h3>Not measured</h3><ul>{nightly.notMeasured.map(item => <li key={`${item.recipe}-${item.system}`}>{item.recipe} · {item.system === 'mac' ? 'macOS' : 'Windows'}: {item.reason}</li>)}</ul></section>}
      </>}
    </section>}
    <div className="grid gap-4 md:grid-cols-[minmax(10rem,0.8fr)_minmax(15rem,1.2fr)_minmax(16rem,1.4fr)]">
      <aside aria-label={t('Playbook library')} className="min-w-0">
        <h2 className="mb-2 text-sm font-semibold">{t('Playbooks')}</h2>
        {grouped.map(([area, items]) => <div key={area} className="mb-3"><h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{area}</h3><div className="space-y-1">{items.map((item) => <button key={item.id} type="button" className={cn('min-h-11 w-full rounded-md px-2 py-2 text-left text-sm', selectedId === item.id ? 'bg-muted font-semibold' : 'hover:bg-muted/60')} onClick={() => setSelectedId(item.id)}><span className="block">{titleFor(item.title, korean)}</span>{item.last && <span className="text-xs text-muted-foreground"><RunState state={item.last.state} t={t} /></span>}</button>)}</div></div>)}
      </aside>
      <div className="min-w-0">
        {selected ? <>
          <h2 className="text-lg font-semibold">{titleFor(selected.title, korean)}</h2><p className="mt-1 text-sm text-muted-foreground">{selected.why}</p>
          <ol className="mt-3 space-y-2">{selected.steps.map((step) => <li key={step.id} className="rounded-md border border-border px-3 py-2 text-sm"><span className="font-medium">{step.says ?? step.id}</span><span className="ml-2 text-xs text-muted-foreground">{step.do}</span></li>)}</ol>
          <div className="mt-4 space-y-3"><h3 className="text-sm font-semibold">{t('Inputs')}</h3>{Object.entries(selected.inputs).map(([key, input]) => <label key={key} className="block text-sm"><span className="mb-1 block">{key}</span><input className="min-h-11 w-full rounded-md border border-input bg-background px-3" value={inputs[key] ?? String(input.default ?? '')} onChange={(event) => setInputs((current) => ({ ...current, [key]: event.target.value }))} /></label>)}
            <label className="block text-sm"><span className="mb-1 block">{t('Machine')}</span><select className="min-h-11 w-full rounded-md border border-input bg-background px-3" value={machine} onChange={(event) => setMachine(event.target.value)}><option value="">{t('Choose a machine')}</option>{machinesOf(selected, catalog.machines).map((item) => <option key={item.id} value={item.id} disabled={!item.free}>{item.id}{item.free ? '' : ` — ${item.why ?? t('not free')}`}</option>)}</select></label>
            <button type="button" disabled={busy || !machine} className="min-h-11 rounded-md bg-primary px-4 text-primary-foreground disabled:opacity-50" onClick={() => void run(startRequest())}>{t('Run')}</button>
          </div>
          {!!catalog.missing.length && <div className="mt-4 rounded-md border border-border p-3 text-sm"><h3 className="font-semibold">{t('Missing tools')}</h3><ul className="mt-1 list-disc pl-5">{catalog.missing.map((item) => <li key={`${item.driver}-${item.action}`}>{item.driver} · {item.action}</li>)}</ul></div>}
        </> : <p className="text-sm text-muted-foreground">{t('No playbook is available.')}</p>}
      </div>
      <div className="min-w-0"><h2 className="text-sm font-semibold">{t('Runs')}</h2>{error && <p role="alert" className="my-2 text-sm text-destructive">{error}</p>}{runs.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{t('No runs yet.')}</p> : <div className="mt-2 space-y-2">{runs.map((item) => <button key={item.id} type="button" className={cn('min-h-11 w-full rounded-md border border-border p-2 text-left', selectedRunId === item.id && 'bg-muted')} onClick={() => setSelectedRunId(item.id)}><span className="flex items-center justify-between gap-2"><span className="truncate text-sm">{item.id}</span><RunState state={item.state} t={t} /></span><span className="text-xs text-muted-foreground">{item.machine} · {item.seconds.toFixed(1)}s</span></button>)}</div>}
        {selectedRun && detail && <div className="mt-4 border-t border-border pt-3"><div className="flex flex-wrap gap-2"><button type="button" className="min-h-11 rounded-md border border-border px-3 text-sm" onClick={() => void run({ replay_of: selectedRun.id })}>{t('Run again')}</button><button type="button" className="min-h-11 rounded-md border border-border px-3 text-sm" onClick={() => void run({ replay_of: selectedRun.id, commit: 'newest' })}>{t('Run on the newest version')}</button>{isRunning(selectedRun.state) && <button type="button" className="min-h-11 rounded-md border border-destructive/50 px-3 text-sm text-destructive" onClick={() => void stop()}>{t('Stop')}</button>}{lastGood && lastGood.id !== selectedRun.id && <button type="button" className="min-h-11 rounded-md border border-border px-3 text-sm" onClick={() => { setCompareWith(lastGood.id); if (!details[lastGood.id]) void loadDetail(lastGood.id); }}>{t('Compare with the last good run')}</button>}</div>
          <ol className="mt-3 space-y-2">{detail.steps.map((step) => <StepCard key={step.id} client={client} runId={selectedRun.id} step={step} playbook={selected} expanded={expanded === step.id} onToggle={() => setExpanded((current) => current === step.id ? null : step.id)} t={t} />)}</ol>
          <div className="mt-3 rounded-md border border-border"><h3 className="border-b border-border px-3 py-2 text-sm font-semibold">{t('Live log')}</h3><VirtualLog lines={detail.log.lines} live={isRunning(selectedRun.state)} t={t} /></div>
          {compareDetail && <div className="mt-3 rounded-md border border-border p-3"><h3 className="text-sm font-semibold">{t('Compare by step')}</h3><div className="mt-2 space-y-2 text-xs">{detail.steps.map((step) => { const other = compareDetail.steps.find((candidate) => candidate.id === step.id); return <div key={step.id} className="grid grid-cols-[1fr_auto_auto] gap-2"><span>{step.id}</span><span>{other?.state ?? '—'}</span><span>{step.state}</span></div>; })}</div></div>}
        </div>}
      </div>
    </div>
    {visible && selectedId && <PairView client={client} runs={runs} playbook={selectedId} />}
  </section>;
}
