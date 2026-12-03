// PWA · NEXUS tab status panel (Phase N-4 PR π)
//
// Shared header for TabDetail · shows status badge · pid · restart count ·
// lastError truncation. Pure presentation; consuming components pull
// data via useNexusTab(id).

'use client';

import type { NexusTabState } from '../types';
import { StatusBadge } from './status-badge';

export interface TabStatusPanelSubagents {
  readonly badgeText: string;
  readonly wipCount: number;
  readonly rows: readonly {
    readonly workerId: string;
    readonly text: string;
    readonly color: 'green' | 'red' | 'yellow' | 'dim';
    readonly spectatorPaneId: string;
  }[];
}

export interface TabStatusPanelProps {
  tab: NexusTabState;
  subagents?: TabStatusPanelSubagents | null;
  onSpectate?: (spectatorPaneId: string, workerId: string) => void;
}

export function TabStatusPanel({ tab, subagents, onSpectate }: TabStatusPanelProps) {
  return (
    <header className="flex flex-col gap-1 border-b pb-3 mb-3">
      <div className="flex items-center gap-3">
        <StatusBadge status={tab.status} label />
        <h2 className="text-lg font-semibold flex-1 truncate" title={tab.spec.id}>
          {tab.spec.label}
        </h2>
        {subagents?.badgeText ? (
          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700" data-testid="tab-subagent-badge">
            {subagents.badgeText}
          </span>
        ) : null}
        <span className="text-xs text-muted-foreground" title={tab.spec.id}>
          {tab.spec.kind}
        </span>
      </div>
      {subagents && subagents.rows.length > 0 ? (
        <ul className="mt-1 flex flex-col gap-1 text-xs" aria-label="tab-subagents">
          {subagents.rows.map((row) => (
            <li key={row.workerId}>
              <button
                type="button"
                className={`text-left hover:underline ${
                  row.color === 'red'
                    ? 'text-red-600'
                    : row.color === 'green'
                      ? 'text-emerald-600'
                      : row.color === 'yellow'
                        ? 'text-amber-600'
                        : 'text-muted-foreground'
                }`}
                onClick={() => onSpectate?.(row.spectatorPaneId, row.workerId)}
              >
                {row.text}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <div className="flex justify-between">
          <dt>pid</dt>
          <dd>{tab.pid ?? '—'}</dd>
        </div>
        <div className="flex justify-between">
          <dt>restarts (1h)</dt>
          <dd>{tab.restartCount}</dd>
        </div>
        {tab.startedAt && (
          <div className="flex justify-between col-span-2">
            <dt>started</dt>
            <dd>{new Date(tab.startedAt).toLocaleString()}</dd>
          </div>
        )}
      </dl>
      {tab.lastError && (
        <div className="text-xs text-rose-600 mt-2 break-all">
          <span className="font-semibold">lastError:</span> {tab.lastError.slice(0, 200)}
        </div>
      )}
    </header>
  );
}
