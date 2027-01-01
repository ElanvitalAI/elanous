'use client';

// WEAVE-PLAY-CANVAS — the Play result panel under the weave canvas:
// ① output widget (web · terminal · design · message · json) ② edge table (axis · node · status · invariants · pass rate)
// ③ live edit inspector (paused node · sim only) ④ assumption set preview (read-only YAML ⊕ diff line counts).
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { FramePreview } from '../design/DesignCanvasEditor';
import { DaemonContext } from '../providers/DaemonProvider';
import { getDesignBoard, type DesignBoard } from '../../lib/design/design-boards-client';
import type { NodeRunStatus } from '@/components/workflows/run-status-helpers';
import { getWeavePlay, putWeavePlayAssumptions, WEAVE_PLAY_OUTPUT_POLICY, type WeavePlayClient } from '@/lib/weave-play-api';
import type { PlayOutput, PlayResult } from '../../../../../src/nexus/api/weave-play-wire';
import type { CanvasGraph } from './graph-canvas-model';
import { runPlay, type SessionUpdate } from './WeavePlayControl';
import {
  activeSet, canvasStatusOf, changedWith, continueRequest, designOutputView, elanSimUnlinked, edgeRowsSorted, INVARIANT_LABELS, liveEditDraft, OUTPUT_TAB_LABEL,
  outputTabs, passRateText, pickOutputTab, resultOf, setDiffLines, setYaml, tabOf, terminalWorkbenchCell, webSandboxFrame, type LiveEditDraft, type OutputTab, type WeavePlaySession,
  liveRunGate, screenActionBadgeOf, SCREEN_ACTION_BADGE_LABEL, failedPlaySteps,
} from './weave-play-model';

export function WeavePlayFailures({ steps, selection }: { steps: PlayResult['steps']; selection?: { node: string } | null }) {
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { if (selection) setSelected(selection.node); }, [selection]);
  const failures = failedPlaySteps(steps);
  const current = failures.find(failure => failure.node === selected);
  if (!failures.length) return null;
  return <section aria-label="Failed steps" data-el="weave.play.failures">
    <h3 className="font-semibold">Failed steps</h3>
    {failures.map(failure => <button key={failure.node} type="button" data-el="weave.play.failure"
      className="mr-2 text-red-700 underline" onClick={() => setSelected(failure.node)}>{failure.node}</button>)}
    {current && <p data-el="weave.play.failure.reason">{current.reason ?? 'No error was recorded.'}</p>}
  </section>;
}

/** WEAVE-PLAY-OUTPUT-TERMINAL — ANSI stripped · monospace · last N lines (policy) · [전체]. The Workbench terminal cell
 *  renders the same `terminalWorkbenchCell` adapter. */
export function TerminalOutput({ output }: { output: PlayOutput }) {
  const [expanded, setExpanded] = useState(false);
  const { view } = terminalWorkbenchCell(output, WEAVE_PLAY_OUTPUT_POLICY.terminalTailLines, expanded);
  return <div data-el="weave.play.output.terminal.cell">
    {view.hidden > 0 && <div className="text-[11px] text-muted-foreground">{view.hidden} lines hidden · Last {view.lines.length} lines</div>}
    <pre data-el="weave.play.output.terminal" data-empty={view.empty ? 'true' : undefined} className="max-h-48 overflow-auto rounded bg-black p-2 font-mono text-[11px] whitespace-pre text-green-200">{expanded ? view.full : view.lines.join('\n')}</pre>
    {view.canExpand && <button type="button" data-el="weave.play.output.terminal.full" aria-expanded={expanded}
      className="mt-1 text-[11px] underline" onClick={() => setExpanded((v) => !v)}>{expanded ? 'Last ' + WEAVE_PLAY_OUTPUT_POLICY.terminalTailLines + ' lines' : 'All'}</button>}
  </div>;
}

function DesignReason({ children }: { children: string }) {
  return <span data-el="weave.play.output.design.reason" className="rounded bg-muted px-2 py-1 text-xs text-muted-foreground">{children}</span>;
}

function DesignFrameThumbnail({ boardId, frameId, projectId }: NonNullable<ReturnType<typeof designOutputView>['target']>) {
  const client = useContext(DaemonContext)?.client;
  const [board, setBoard] = useState<DesignBoard | null | undefined>(undefined);
  useEffect(() => {
    if (!client) return;
    let active = true;
    void getDesignBoard(client, boardId, projectId).then((result) => {
      if (active) setBoard(result.ok ? result.board : null);
    });
    return () => { active = false; };
  }, [client, boardId, projectId]);

  if (!client) return <DesignReason>디자인 보드에 연결할 수 없음</DesignReason>;
  if (board === undefined) return <span role="status" className="text-xs">시안을 불러오는 중…</span>;
  const frame = board?.frames.find((candidate) => candidate.id === frameId);
  if (!board || !frame) return <DesignReason>디자인 프레임을 불러올 수 없음</DesignReason>;
  return <FramePreview board={board} frame={frame} maxWidth={240} maxHeight={192} />;
}

function DesignOutput({ output }: { output: PlayOutput }) {
  const { src, href, target, reason } = designOutputView(output);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return <div data-el="weave.play.output.design" className="flex flex-col items-start gap-2">
    {src && src !== failedSrc
      ? <img data-el="weave.play.output.design.thumbnail" src={src} alt={output.title} referrerPolicy="no-referrer"
          onError={() => setFailedSrc(src)} className="max-h-48 max-w-full rounded border border-border" />
      : target
        ? <div data-el="weave.play.output.design.thumbnail"><DesignFrameThumbnail key={href} {...target} /></div>
        : !output.design && output.body && <div className="break-all text-xs">{output.body}</div>}
    {reason && <DesignReason>{reason}</DesignReason>}
    {failedSrc && failedSrc === src && !target && <DesignReason>시안 이미지를 불러올 수 없음</DesignReason>}
    {href && <a data-el="weave.play.output.design.open" href={href} className="text-xs underline">디자인 캔버스에서 열기</a>}
  </div>;
}

function OutputBody({ output }: { output: PlayOutput }) {
  const tab = tabOf(output);
  if (tab === 'web') {
    // Empty sandbox (no allow-scripts) and a script-stripped srcdoc: the page is looked at, never run.
    // One iframe per policy size (phone · tablet · desktop) — the same static document in each.
    const frame = webSandboxFrame(output.body);
    return <div data-el="weave.play.output.web" data-scripts={frame.scriptsRemoved} className="flex flex-wrap gap-2">
      {frame.sizes.map((size) => <iframe key={size.id} data-el={`weave.play.output.web.size.${size.id}`} data-size={size.id}
        title={`${output.title} · ${size.id}`} sandbox={frame.sandbox} srcDoc={frame.srcdoc}
        width={size.widthPx} height={size.heightPx}
        className="max-w-full rounded border border-border bg-white" />)}
    </div>;
  }
  if (tab === 'terminal') return <TerminalOutput output={output} />;
  if (tab === 'design') return <DesignOutput output={output} />;
  if (tab === 'message') {
    return <div data-el="weave.play.output.message" className="max-w-prose rounded-2xl rounded-bl-sm bg-sky-600/10 px-3 py-2 text-xs whitespace-pre-wrap">{output.body}</div>;
  }
  return <details data-el="weave.play.output.json" className="text-xs"><summary className="cursor-pointer">JSON 펼치기</summary>
    <pre className="max-h-48 overflow-auto font-mono text-[11px]">{output.body}</pre></details>;
}

/** RTCU-WEAVE-PLAY-NODE — a screen-action output: its badge («계획 미리보기» is never proof) ⊕ the locked live button. */
function ScreenActionGate({ output }: { output: PlayOutput }) {
  const badge = screenActionBadgeOf(output);
  if (!badge) return null;
  const gate = liveRunGate(badge);
  return <>
    <span data-el="weave.play.output.screen-action.badge" data-badge={badge} title="증명으로 세지 않음"
      className="ml-1 rounded-full bg-sky-500/15 px-1.5 py-px text-[11px] font-semibold">{SCREEN_ACTION_BADGE_LABEL[badge]}</span>
    <button type="button" disabled={gate.locked} title={gate.reason} data-el="weave.play.output.screen-action.live"
      className="ml-1 rounded border border-border px-1.5 py-px text-[11px] disabled:opacity-50">live 실행 · {gate.reason}</button>
  </>;
}

export function WeavePlayOutputs({ outputs, graph = null }: { outputs: readonly PlayOutput[]; graph?: CanvasGraph | null }) {
  const [preferred, setPreferred] = useState<OutputTab | null>(null);
  const tab = pickOutputTab(outputs, preferred);
  if (!tab) return <p className="text-xs text-muted-foreground" data-el="weave.play.output.empty">출력 없음</p>;
  return <div data-el="weave.play.output">
    <div role="tablist" className="mb-1 flex gap-1">
      {outputTabs(outputs).map((t) => <button key={t} type="button" role="tab" aria-selected={t === tab} data-el={`weave.play.output.tab.${t}`}
        onClick={() => setPreferred(t)} className={`rounded px-2 py-0.5 text-xs ${t === tab ? 'bg-primary/15 font-semibold' : ''}`}>{OUTPUT_TAB_LABEL[t]}</button>)}
    </div>
    <div className="flex flex-col gap-2">
      {outputs.filter((o) => tabOf(o) === tab).map((o, i) => <div key={`${o.node}-${i}`}>
        <div className="mb-0.5 text-[11px] text-muted-foreground">{o.title} · <span className="font-mono">{o.node}</span>{o.contract ? ` · ${o.contract}` : ''}
          {elanSimUnlinked(graph, o.node) && <span data-el="weave.play.output.elan-sim-unlinked" title="엘란·기관 노드는 엘란 시뮬이 돌립니다(M2) — M0 은 가정 세트 스텁 출력"
            className="ml-1 rounded-full bg-amber-500/15 px-1.5 py-px text-[11px] font-semibold text-amber-800 dark:text-amber-300">엘란 시뮬 미연결</span>}
          <ScreenActionGate output={o} /></div>
        <OutputBody output={o} />
      </div>)}
    </div>
  </div>;
}

function LiveEdit({ result, draft, setDraft, onContinue, busy }: {
  result: PlayResult; draft: LiveEditDraft; setDraft: (draft: LiveEditDraft) => void; onContinue: () => void; busy: boolean;
}) {
  const changed = Object.keys(changedWith(draft)).length;
  const keys = Object.keys(draft.values);
  return <section data-el="weave.play.live-edit" aria-label="라이브 편집" className="flex flex-col gap-1.5 text-xs">
    <h3 className="font-semibold">라이브 편집 · <span className="font-mono">{draft.node}</span> 앞에서 멈춤</h3>
    <p className="text-muted-foreground">sim 에서만 자유 · test/live 는 사람 확인(M1)</p>
    {keys.length === 0 && <p className="text-muted-foreground">이 노드에는 with: 값이 없습니다 — 아래에 새 키를 더하세요.</p>}
    {keys.map((key) => <label key={key} className="flex items-center gap-2">
      <span className="w-28 truncate font-mono">{key}</span>
      <input data-el={`weave.play.live-edit.value.${key}`} aria-label={`${draft.node}.${key}`} value={draft.values[key] ?? ''} disabled={busy}
        onChange={(event) => setDraft({ ...draft, values: { ...draft.values, [key]: event.target.value } })}
        className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono" />
    </label>)}
    <NewKey disabled={busy} onAdd={(key) => { if (key && !(key in draft.values)) setDraft({ ...draft, values: { ...draft.values, [key]: '' } }); }} />
    <input aria-label="바꾸는 이유" placeholder="왜(선택)" value={draft.why} disabled={busy}
      onChange={(event) => setDraft({ ...draft, why: event.target.value })} className="rounded border border-border bg-background px-1.5 py-0.5" />
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" data-el="weave.play.live-edit.continue" disabled={busy || changed === 0} onClick={onContinue}
        className="rounded border border-violet-600/60 bg-violet-600/10 px-2.5 py-1 font-semibold disabled:opacity-50">바꾸고 이어 돌리기{changed ? ` (${changed})` : ''}</button>
      <button type="button" data-el="weave.play.live-edit.promote" disabled title="기존 diff 엔진으로(M1)"
        className="rounded border border-border px-2.5 py-1 opacity-50">정본으로 굳히기</button>
      <span className="text-muted-foreground">플레이 {result.playId}</span>
    </div>
  </section>;
}

function NewKey({ onAdd, disabled }: { onAdd: (key: string) => void; disabled: boolean }) {
  const [key, setKey] = useState('');
  return <span className="flex items-center gap-1">
    <input aria-label="새 키" placeholder="새 키" value={key} disabled={disabled} onChange={(event) => setKey(event.target.value)}
      className="w-28 rounded border border-border bg-background px-1.5 py-0.5 font-mono" />
    <button type="button" disabled={disabled || !key.trim()} onClick={() => { onAdd(key.trim()); setKey(''); }}
      className="rounded border border-border px-2 py-0.5 disabled:opacity-50">키 더하기</button>
  </span>;
}

export function WeavePlayPanel({ session, client, graph, onSession, onStatus, failureSelection }: {
  session: WeavePlaySession;
  client: WeavePlayClient;
  graph: CanvasGraph | null;
  onSession: SessionUpdate;
  onStatus: (status: Record<string, NodeRunStatus> | undefined) => void;
  failureSelection?: { node: string } | null;
}): React.ReactNode {
  const result = resultOf(session.phase);
  const phase = session.phase;
  const edges = 'edges' in phase ? phase.edges : null;
  const set = activeSet(session);
  const busy = phase.kind === 'playing';
  const [draft, setDraft] = useState<LiveEditDraft | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const applyInFlight = useRef(false);
  // The graph epoch the panel shows now (-1 once unmounted) — a late answer for another epoch, an older row click or an
  // unmounted panel is dropped.
  const epochNow = useRef(session.epoch);
  epochNow.current = session.epoch;
  useEffect(() => () => { epochNow.current = -1; }, []);
  const rowAsked = useRef(0);
  // A new paused Play opens a fresh draft for its paused node; anything else closes the inspector.
  const pausedKey = result?.status === 'paused' ? `${result.playId}:${result.pausedAt}:${result.interventions.length}` : null;
  useEffect(() => { setDraft(result ? liveEditDraft(result, graph, set) : null); }, [pausedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (edges ? edgeRowsSorted(edges) : []), [edges]);
  if (phase.kind === 'idle') return null;
  const shown = session.shown ?? result;

  const showRow = async (playId: string) => {
    setRowError(null);
    const { graphId, epoch } = session;
    const ask = ++rowAsked.current;
    const response = await getWeavePlay(client, graphId, playId);
    if (epochNow.current !== epoch || rowAsked.current !== ask) return;
    if (!response.ok) { setRowError(response.error); return; }
    onSession((s) => (s.graphId === graphId && s.epoch === epoch ? { ...s, shown: response.play } : s));
    onStatus(canvasStatusOf(response.play));
  };
  const showMain = () => {
    onSession((s) => ({ ...s, shown: null }));
    if (result) onStatus(canvasStatusOf(result));
  };
  const onContinue = () => {
    if (!result || !draft) return;
    const request = continueRequest(result, draft, set?.name ?? session.set, session.playedYaml);
    const epoch = session.epoch;
    if (request) void runPlay(client, session.graphId, epoch, request, onSession, onStatus, () => epochNow.current === epoch);
  };
  const others = (session.doc?.sets ?? []).filter((s) => s.name !== set?.name);
  const receipt = session.abReceipt?.ok ? session.abReceipt.receipt : null;
  const bSet = session.comparison?.[1]?.set;
  const lockReason = !receipt ? 'No valid A/B receipt is available.'
    : receipt.verdict === 'b-regressed' ? `B regressed: ${receipt.decision.rationale}`
      : !bSet || !session.doc?.sets.some(s => s.name === bSet) ? 'The B assumption set is unavailable.' : null;
  const applyB = async () => {
    if (lockReason || !bSet || !session.doc || applyInFlight.current) return;
    applyInFlight.current = true;
    setApplying(true); setApplyError(null);
    const { epoch, graphId, doc } = session;
    const next = { ...doc, default: bSet };
    const answer = await putWeavePlayAssumptions(client, graphId, next);
    applyInFlight.current = false;
    if (epochNow.current !== epoch) return;
    setApplying(false);
    if (!answer.ok) { setApplyError(answer.error); return; }
    onSession(s => s.epoch === epoch && s.graphId === graphId ? { ...s, doc: next, set: bSet } : s);
  };

  return <section data-el="weave.play.panel" aria-label="플레이 결과" className="flex max-h-[45vh] flex-col gap-3 overflow-y-auto border-t border-border px-3 py-2 text-xs">
    {session.comparison && <section data-el="weave.play.ab.card" aria-label="A/B comparison">
      <h3 className="font-semibold">A/B comparison</h3>
      {receipt ? <p data-el="weave.play.ab.verdict">{receipt.verdict} · {receipt.decision.rationale}</p>
        : <p role="alert">{session.abReceipt?.ok === false ? session.abReceipt.error : 'A/B receipt unavailable'}</p>}
      <button type="button" data-el="weave.play.ab.apply" disabled={!!lockReason || applying} title={lockReason ?? 'Set B as the default'} onClick={() => void applyB()}>Apply B</button>
      {lockReason && <p data-el="weave.play.ab.lock-reason">{lockReason}</p>}
      {applyError && <p role="alert">{applyError}</p>}
      <div className="flex flex-wrap gap-4" data-el="weave.play.ab.axes">
        {session.comparison.map(({ set, response }, index) => <table key={set} data-el="weave.play.ab.axis-table" className="min-w-[12rem] flex-1 text-left">
          <caption className="text-left font-semibold">{index === 0 ? 'A' : 'B'} · {set}</caption>
          <tbody>
            <tr><th>Status</th><td>{response.ok ? response.play.status : 'Unavailable'}</td></tr>
            <tr><th>Cost (USD)</th><td>{response.ok ? response.play.costUsd : 'Unavailable'}</td></tr>
            <tr><th>Interventions</th><td>{response.ok ? response.play.interventions.length : 'Unavailable'}</td></tr>
            {receipt && Object.entries(index === 0 ? receipt.axes.a : receipt.axes.b).map(([axis, value]) => <tr key={axis}><th>{axis}</th><td>{value}</td></tr>)}
          </tbody>
        </table>)}
      </div>
      {receipt && <table data-el="weave.play.ab.decision-input" className="text-left"><caption>Comparison axes</caption><tbody>
        {Object.entries(receipt.axes.input).map(([axis, value]) => <tr key={axis}><th>{axis}</th><td>{value}</td></tr>)}
      </tbody></table>}
      {receipt && <p data-el="weave.play.ab.new-failures">B new failures: {receipt.axes.bNewFailures.length ? receipt.axes.bNewFailures.join(', ') : 'None'}</p>}
      <table className="w-full text-left"><thead><tr><th>Assumption set</th><th>Status</th><th>Play ID</th><th>Output</th></tr></thead>
        <tbody>{session.comparison.map(({ set, response }) => <tr key={set} data-el="weave.play.ab.row">
          <th>{set}</th><td>{response.ok ? response.play.status : 'refused'}</td>
          <td>{response.ok ? response.play.playId : '—'}</td>
          <td>{response.ok ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(response.play.outputs, null, 2)}</pre>
            : <span role="alert">{response.error} {response.lines?.join(' · ')} · Review assumptions and retry Play A/B.</span>}</td>
        </tr>)}</tbody>
      </table>
    </section>}
    {phase.kind === 'refused' && <div role="alert" data-el="weave.play.refused" className="text-red-700 dark:text-red-400">
      <strong>{phase.error}</strong>{phase.lines.length > 0 && <ul className="list-disc pl-4">{phase.lines.map((line) => <li key={line}>{line}</li>)}</ul>}
    </div>}
    {shown && <div className="flex flex-wrap gap-4">
      <div className="min-w-[16rem] flex-1">
        <h3 className="mb-1 font-semibold">출력{session.shown ? <> · 엣지 플레이 <span className="font-mono">{session.shown.playId}</span>{' '}
          <button type="button" data-el="weave.play.show-main" onClick={showMain} className="underline">본 플레이로</button></> : ''}</h3>
        {shown.advice && <p role="note" className="mb-2 text-sm">{shown.advice}</p>}
        <WeavePlayFailures key={shown.playId} steps={shown.steps} selection={failureSelection} />
        <WeavePlayOutputs outputs={shown.outputs} graph={graph} />
      </div>
      {result && result.status === 'paused' && draft && !session.shown && <div className="min-w-[16rem] flex-1">
        <LiveEdit result={result} draft={draft} setDraft={setDraft} onContinue={onContinue} busy={busy} />
      </div>}
      {result && result.interventions.length > 0 && <div className="min-w-[12rem]" data-el="weave.play.interventions">
        <h3 className="mb-1 font-semibold">개입 {result.interventions.length}</h3>
        <ul className="flex flex-col gap-1">{result.interventions.map((row) => <li key={row.seq} className="font-mono text-[11px]">
          #{row.seq} {row.node} · {JSON.stringify(row.before)} → {JSON.stringify(row.after)}{row.why ? ` · ${row.why}` : ''}
        </li>)}</ul>
      </div>}
    </div>}
    {edges && <div data-el="weave.play.edge-table">
      <h3 className="mb-1 font-semibold">엣지 시나리오(Edge scenarios) · 시드 {edges.seed} · 통과 <span data-el="weave.play.edge-rate">{passRateText(edges)}</span></h3>
      {rowError && <p role="alert" className="text-red-700 dark:text-red-400">{rowError}</p>}
      <table className="w-full text-left">
        <thead><tr className="text-muted-foreground"><th>축</th><th>대상 노드</th><th>상태</th>{INVARIANT_LABELS.map((inv) => <th key={inv.key}>{inv.label}</th>)}<th>판정</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} data-el="weave.play.edge-row" data-pass={row.pass ? 'pass' : 'fail'}
          onClick={() => { void showRow(row.playId); }} aria-selected={session.shown?.playId === row.playId}
          className={`cursor-pointer hover:bg-muted ${session.shown?.playId === row.playId ? 'bg-primary/10' : ''}`}>
          <td className="font-mono">{row.axis}</td><td className="font-mono">{row.target}</td><td>{row.status}</td>
          {INVARIANT_LABELS.map((inv) => <td key={inv.key}>{row.invariants[inv.key] ? '✓' : '✗'}</td>)}
          <td className={row.pass ? 'text-emerald-700 dark:text-emerald-400' : 'font-semibold text-red-700 dark:text-red-400'}>{row.pass ? '통과' : '실패'}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {set && <details data-el="weave.play.set-preview">
      <summary className="cursor-pointer font-semibold">가정 세트(Assumptions) · {set.name}
        {others.length > 0 && <span className="font-normal text-muted-foreground"> · {others.map((o) => `${o.name} 와 차이 ${setDiffLines(set, o)} 줄`).join(' · ')}</span>}</summary>
      <pre className="mt-1 max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-[11px]">{setYaml(set)}</pre>
    </details>}
  </section>;
}
