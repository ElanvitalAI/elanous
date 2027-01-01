import { useEffect, useRef, useState } from 'react';
import { ELS_POPUP_TERMINAL_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { DaemonClient } from '@/lib/daemon-client';
import { COMPUTER_ONLY, isComputerOnly } from '@/lib/computer-only';
import { useWords } from '@/lib/screen-words';

interface PopupRow {
  address: string;
  host: string;
  title: string;
  inputHolder?: string;
  canType: boolean;
}

export function PopupTerminals({ client }: { client: Pick<DaemonClient, 'fetchJson'> }) {
  const t = useWords();
  const [expanded, setExpanded] = useState(false);
  const [panes, setPanes] = useState<PopupRow[]>([]);
  const [selected, setSelected] = useState('');
  const [held, setHeld] = useState('');
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<string | undefined>(undefined);
  const pane = panes.find(row => row.address === selected);

  async function refresh() {
    try {
      const result = await client.fetchJson<{ panes: PopupRow[] }>(ELS_POPUP_TERMINAL_PATH);
      setPanes(result.panes);
      setSelected(previous => result.panes.some(row => row.address === previous) ? previous : result.panes[0]?.address ?? '');
      setHeld(previous => result.panes.some(row => row.address === previous && row.inputHolder === 'Mobile') ? previous : '');
    } catch (error) {
      setMessage(isComputerOnly(error) ? COMPUTER_ONLY : 'Could not load popup terminals.');
    }
  }

  useEffect(() => {
    if (expanded) void refresh();
    // Re-fetch when the panel opens or changes host.
  }, [expanded, client]);

  async function act(action: 'take' | 'type', enter = false) {
    if (!pane?.canType || busy) return;
    setBusy(true);
    setMessage('');
    try {
      controller.current ??= crypto.randomUUID();
      await client.fetchJson(ELS_POPUP_TERMINAL_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, pane: pane.address, controller: controller.current, text, enter }),
      });
      if (action === 'take') setHeld(pane.address);
      else setText('');
      await refresh();
    } catch (error) {
      setHeld('');
      setMessage(isComputerOnly(error) ? COMPUTER_ONLY : error instanceof Error ? error.message : 'Could not send terminal input.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="shrink-0 border-b px-3 py-1.5 text-sm" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer">Popup terminals</summary>
      {expanded && <div className="mt-2 flex flex-wrap items-center gap-2">
        {panes.length ? <select aria-label="Popup terminal" value={selected} disabled={busy} onChange={event => {
          setSelected(event.target.value);
          setText('');
          setMessage('');
        }}>
          {panes.map(row => <option key={row.address} value={row.address}>{row.host} · {row.title || row.address}</option>)}
        </select> : <span>No open popup terminals.</span>}
        <button type="button" onClick={() => void refresh()} disabled={busy}>Refresh</button>
        {pane && <>
          <span>{pane.inputHolder ? `${pane.inputHolder} has input` : 'Input is available'}</span>
          {pane.canType ? <button type="button" disabled={busy} onClick={() => void act('take')}>Take control</button>
            : <span>Direct typing is unavailable on this host.</span>}
          {held === selected && pane.canType && <form className="flex grow flex-wrap gap-2" onSubmit={event => {
            event.preventDefault();
            void act('type', true);
          }}>
            <input className="min-w-0 grow rounded border bg-background px-2" aria-label="Terminal input" value={text}
              autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={busy} onChange={event => setText(event.target.value)} />
            <button type="button" disabled={busy || !text} onClick={() => void act('type')}>Type</button>
            <button type="submit" disabled={busy}>Enter</button>
          </form>}
        </>}
        {message && <span role="status">{message === COMPUTER_ONLY ? t(message) : message}</span>}
      </div>}
    </details>
  );
}
