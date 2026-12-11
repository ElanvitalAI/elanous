// Surface-unification ROADMAP §B1 (2026-05-11) — Schedule trigger
// form. Variant-specific editor invoked by WorkflowNodeEditor when
// the selected node is a scheduleTrigger. Self-contained draft state +
// 500ms debounce upstream — caller only needs to pipe definitions
// through onChange.
//
// Form coverage: cron preset palette → raw cron / interval ms → tz +
// jitter + max_runs + enabled. The schema (src/workflow-runtime/schema
// .ts §scheduleTrigger) gates submit; daemon-side wiring of tz /
// jitter / max_runs is tracked as a follow-up (cron-source migration).

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowDefinitionLike } from '../workflow-graph-layout';
import { TriggerEditorBase, TriggerField } from './TriggerEditorBase';
import { CRON_PRESETS, previewCron } from './cron-preview';
import { automationCron, automationMonthlyEstimate, automationNextRuns, automationSelectionFromCron, writePayload, type SchedulePayload } from './automations-picker';

const AUTO_SAVE_DEBOUNCE_MS = 500;

interface ScheduleTriggerEditorProps {
  definition: WorkflowDefinitionLike;
  nodeId: string;
  onChange: (next: WorkflowDefinitionLike) => void;
  /** Known cost of one run (USD) — e.g. the node cost-badge total; absent = unknown, shown as «—». */
  costPerRunUsd?: number | null;
}

function readPayload(node: Record<string, unknown> | undefined): SchedulePayload {
  const raw = node?.['scheduleTrigger'];
  if (!raw || typeof raw !== 'object') return { type: 'interval', interval: 3600000 };
  const p = raw as Record<string, unknown>;
  const type = p['type'] === 'cron' ? 'cron' : 'interval';
  return {
    type,
    cron: typeof p['cron'] === 'string' ? (p['cron'] as string) : undefined,
    interval: typeof p['interval'] === 'number' ? (p['interval'] as number) : undefined,
    timezone: typeof p['timezone'] === 'string' ? (p['timezone'] as string) : undefined,
    jitter_seconds: typeof p['jitter_seconds'] === 'number' ? (p['jitter_seconds'] as number) : undefined,
    max_runs: typeof p['max_runs'] === 'number' ? (p['max_runs'] as number) : undefined,
    enabled: typeof p['enabled'] === 'boolean' ? (p['enabled'] as boolean) : undefined,
    automation: p['automation'] === true,
  };
}

export function ScheduleTriggerEditor({ definition, nodeId, onChange, costPerRunUsd }: ScheduleTriggerEditorProps) {
  const node = (definition.nodes ?? []).find((n) => n.id === nodeId);
  const initial = readPayload(node);
  const [type, setType] = useState<'cron' | 'interval'>(initial.type);
  const [cron, setCron] = useState<string>(initial.cron ?? '0 9 * * *');
  const [intervalMs, setIntervalMs] = useState<string>(String(initial.interval ?? 3600000));
  const [timezone, setTimezone] = useState<string>(initial.timezone ?? 'Asia/Seoul');
  const [jitter, setJitter] = useState<string>(String(initial.jitter_seconds ?? ''));
  const [maxRuns, setMaxRuns] = useState<string>(String(initial.max_runs ?? ''));
  const [enabled, setEnabled] = useState<boolean>(initial.enabled !== false);
  const [automation, setAutomation] = useState(initial.automation === true);
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [time, setTime] = useState('09:00');
  const [minutes, setMinutes] = useState('60');
  const [pickerError, setPickerError] = useState(false);
  // Derived from the current cron, so a reopened Automation shows its next runs and monthly estimate again.
  const automationSelection = type === 'cron' && timezone === 'Asia/Seoul' && enabled ? automationSelectionFromCron(cron) : null;
  const automationPreview = automationSelection
    ? { dates: automationNextRuns(automationSelection, new Date(), 3), monthly: automationMonthlyEstimate(automationSelection, costPerRunUsd)! }
    : null;
  const applyPicker = (kind: 'daily' | 'interval') => {
    const selection = kind === 'daily' ? { kind, days, time } : { kind, minutes: Number(minutes) };
    const expression = automationCron(selection);
    setPickerError(!expression);
    if (!expression) return;
    setCron(expression);
    setTimezone('Asia/Seoul');
    setType('cron');
    setAutomation(true);
  };

  // Rehydrate when node changes (e.g. user clicks a different node).
  useEffect(() => {
    const p = readPayload(node);
    setType(p.type);
    if (p.cron) setCron(p.cron);
    if (typeof p.interval === 'number') setIntervalMs(String(p.interval));
    if (p.timezone) setTimezone(p.timezone);
    setJitter(typeof p.jitter_seconds === 'number' ? String(p.jitter_seconds) : '');
    setMaxRuns(typeof p.max_runs === 'number' ? String(p.max_runs) : '');
    setEnabled(p.enabled !== false);
    setAutomation(p.automation === true);
  }, [nodeId, node]);

  const buildPayload = useCallback((): SchedulePayload => {
    const intervalParsed = Number(intervalMs);
    const jitterParsed = jitter === '' ? undefined : Number(jitter);
    const maxRunsParsed = maxRuns === '' ? undefined : Number(maxRuns);
    return {
      type,
      cron: type === 'cron' ? cron.trim() : undefined,
      interval: type === 'interval' && Number.isFinite(intervalParsed) ? intervalParsed : undefined,
      timezone: timezone.trim() || undefined,
      jitter_seconds: Number.isFinite(jitterParsed) ? jitterParsed : undefined,
      max_runs: Number.isFinite(maxRunsParsed) ? maxRunsParsed : undefined,
      enabled,
      automation,
    };
  }, [type, cron, intervalMs, timezone, jitter, maxRuns, enabled, automation]);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!node) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onChange(writePayload(definition, nodeId, buildPayload()));
    }, AUTO_SAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [node, nodeId, definition, buildPayload, onChange]);

  const preview = type === 'cron' ? previewCron(cron) : null;
  const intervalSec = Number(intervalMs) / 1000;
  const validationStatus = !enabled
    ? 'warning'
    : type === 'cron' && !preview?.matched
      ? 'warning'
      : 'valid';
  const validationMessage = !enabled
    ? 'disabled'
    : type === 'cron'
      ? preview?.matched
        ? 'cron ok'
        : 'custom cron'
      : Number.isFinite(intervalSec) && intervalSec > 0
        ? `every ${intervalSec}s`
        : 'interval invalid';

  return (
    <TriggerEditorBase
      variantLabel="Automations"
      validationStatus={validationStatus}
      validationMessage={validationMessage}
    >
      <fieldset className="md:col-span-2 flex flex-wrap gap-2 text-xs">
        <legend>Daily</legend>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label, day) => (
          <label key={label}><input type="checkbox" checked={days.includes(day)} onChange={(e) => setDays(e.target.checked ? [...days, day] : days.filter(d => d !== day))} /> {label}</label>
        ))}
        <label>Time <input type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
        <button type="button" onClick={() => applyPicker('daily')}>Use daily</button>
      </fieldset>
      <TriggerField label="Interval (minutes)">
        <input type="number" min="1" value={minutes} onChange={e => setMinutes(e.target.value)} />
        <button type="button" onClick={() => applyPicker('interval')}>Use interval</button>
      </TriggerField>
      {pickerError && <p role="alert">Choose days and a valid time, or an interval that divides an hour or day.</p>}
      {automationPreview && <div className="md:col-span-2 text-xs"><p>Next runs (Asia/Seoul)</p><ol>{automationPreview.dates.map(run => <li key={run.toISOString()}>{new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' }).format(run)}</li>)}</ol><p>{automationPreview.monthly.usd === null ? `About ${automationPreview.monthly.runsPerMonth} runs a month · monthly cost —` : `About ${automationPreview.monthly.runsPerMonth} runs a month · about $${automationPreview.monthly.usd.toFixed(2)} a month`}</p></div>}
      <TriggerField label="type">
        <select
          value={type}
          onChange={(e) => setType(e.target.value as 'cron' | 'interval')}
          className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs"
        >
          <option value="cron">cron</option>
          <option value="interval">interval</option>
        </select>
      </TriggerField>
      <TriggerField label="enabled">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span className="text-text-tertiary">{enabled ? 'on' : 'off'}</span>
        </label>
      </TriggerField>
      {type === 'cron' && (
        <>
          <TriggerField label="presets" full>
            <div className="flex flex-wrap gap-1">
              {CRON_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setCron(p.expression)}
                  data-preset={p.id}
                  className="rounded-md border border-border px-2 py-0.5 font-mono text-[10px] text-text-tertiary hover:bg-surface"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </TriggerField>
          <TriggerField label="cron expression" full hint={preview?.text}>
            <input
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              spellCheck={false}
              className="w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs"
            />
          </TriggerField>
        </>
      )}
      {type === 'interval' && (
        <TriggerField label="interval (ms)" hint={`= ${intervalSec || '?'}s`}>
          <input
            type="number"
            min={1000}
            value={intervalMs}
            onChange={(e) => setIntervalMs(e.target.value)}
            className="w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs"
          />
        </TriggerField>
      )}
      <TriggerField label="timezone (IANA)" hint="e.g. Asia/Seoul · UTC · America/Los_Angeles">
        <input
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          spellCheck={false}
          className="w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs"
        />
      </TriggerField>
      <TriggerField label="jitter (seconds · optional)">
        <input
          type="number"
          min={0}
          value={jitter}
          onChange={(e) => setJitter(e.target.value)}
          placeholder="e.g. 30"
          className="w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs"
        />
      </TriggerField>
      <TriggerField label="max runs (optional)">
        <input
          type="number"
          min={1}
          step={1}
          value={maxRuns}
          onChange={(e) => setMaxRuns(e.target.value)}
          placeholder="unlimited"
          className="w-full rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs"
        />
      </TriggerField>
    </TriggerEditorBase>
  );
}
