'use client';

// DESIGN-RAIL-HOME — «테마로 시작» on the Design home (ED1 ③ «테마 카드 → 토큰 한 번에»). The themes are the daemon's own
// design systems (src/design · the same list the Check tab shows) drawn by the SAME DirectionCards.
// A pick writes the same files the Check tab's pick writes (POST /v1/design-direction).

import Link from 'next/link';
import { useState } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { describePickFailure, groupDirections, useDesignCheck, useSetDesignDirection } from '@/nexus/hooks/use-design-check';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { pageProjectId, withProject } from '@/lib/design/design-project';
import { listDesignBoards, type DesignBoardRow } from '@/lib/design/design-boards-client';
import { applyPaletteToBoard, paletteKeys, type PaletteRoles } from '@/lib/design/apply-palette';
import { DirectionCards } from './DirectionCards';

export const DESIGN_HOME_THEME_COUNT = 4;
type Roles = PaletteRoles;
type Palette = { name: string; roles: Roles };
const keys = paletteKeys;

export function DesignThemeStart() {
  const client = useOptionalNexusClient();
  if (!client) return <p className="text-sm text-muted-foreground">—</p>;
  return <ThemeStartInner key={pageProjectId() ?? ''} />;
}

function ThemeStartInner() {
  const { data } = useDesignCheck();
  const pick = useSetDesignDirection();
  const daemon = useOptionalDaemon();
  const [scope, setScope] = useState<'user' | 'project'>('user');
  const [name, setName] = useState('');
  const [edited, setEdited] = useState<Roles | null>(null);
  const [saved, setSaved] = useState<Palette[]>([]);
  const [message, setMessage] = useState('');
  const [boards, setBoards] = useState<readonly DesignBoardRow[]>([]);
  const [boardId, setBoardId] = useState('');
  const [busy, setBusy] = useState(false);
  const declared = data?.ok ? data.directions?.available.find(d => d.id === data.directions?.declared) : undefined;
  const swatch = declared?.swatch;
  const roles: Roles | null = edited ?? (swatch?.bg && swatch.fg ? {
    primary: swatch.accent, secondary: swatch.muted, accent: swatch.accent, surface: swatch.bg, text: swatch.fg,
  } : null);
  async function action(action: 'save-palette' | 'load-palettes') {
    if (!daemon?.client) { setMessage('Connection unavailable.'); return; }
    try {
      const response = await daemon.client.fetchResponse(withProject('/v1/design/boards'), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, scope, ...(action === 'save-palette' ? { name, roles } : {}) }),
      });
      const body = await response.json();
      if (!response.ok || body.ok !== true || !Array.isArray(body.palettes)) throw new Error(body.reason || 'Could not access palettes.');
      setSaved(body.palettes); setMessage(action === 'save-palette' ? 'Palette saved.' : 'Palettes loaded.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not access palettes.'); }
  }
  async function chooseBoard() {
    if (!daemon?.client) { setMessage('Connection unavailable.'); return; }
    setBusy(true);
    try {
      const result = await listDesignBoards(daemon.client);
      if (result.reason) throw new Error(result.reason);
      setBoards(result.boards); setBoardId('');
      setMessage(result.boards.length ? 'Choose a board.' : 'No boards in this project.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not load boards.'); }
    finally { setBusy(false); }
  }
  async function applyBoard() {
    if (!daemon?.client || !roles || !boardId) return;
    setBusy(true);
    try {
      await applyPaletteToBoard(daemon.client, boardId, roles, pageProjectId());
      setMessage('Palette applied to board.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not apply palette.'); }
    finally { setBusy(false); }
  }
  const directions = data?.ok ? data.directions : undefined;
  const systems = directions ? groupDirections(directions.available).systems.slice(0, DESIGN_HOME_THEME_COUNT) : [];
  return (
    <div className="space-y-2">
      {pick.isError && <p className="rounded-md bg-error/10 p-2 text-sm text-error">{describePickFailure(pick.error)}</p>}
      {directions ? <DirectionCards available={systems} declared={directions.declared} pendingId={pick.isPending ? (pick.variables ?? null) : null} onPick={(id) => { setEdited(null); pick.mutate(id); }} /> : <Link href="/design-check" className="text-sm text-muted-foreground underline underline-offset-4">Check</Link>}
      <section aria-label="Saved palettes" className="space-y-2 rounded-md border p-3 text-sm">
        <h3>Palette</h3>
        {!roles && <p>Select a theme with a complete palette, or load a saved palette.</p>}
        {roles && keys.map(key => <label key={key} className="block">{key} <input aria-label={key} value={roles[key]} onChange={event => setEdited({ ...roles, [key]: event.target.value })} /></label>)}
        <label>Palette name <input value={name} onChange={event => setName(event.target.value)} /></label>{' '}
        <label>Scope <select value={scope} onChange={event => { setScope(event.target.value as 'user' | 'project'); setSaved([]); setMessage(''); }}><option value="user">User</option><option value="project">Project</option></select></label>{' '}
        <button type="button" disabled={!roles || !name.trim()} onClick={() => void action('save-palette')}>Save palette</button>{' '}
        <button type="button" onClick={() => void action('load-palettes')}>Load palettes</button>{' '}
        <button type="button" disabled={!roles || busy} onClick={() => void chooseBoard()}>Apply to a board</button>
        {boards.length > 0 && <><label>Board <select value={boardId} onChange={event => setBoardId(event.target.value)}><option value="">Choose a board</option>{boards.map(board => <option key={board.id} value={board.id}>{board.title}</option>)}</select></label>{' '}<button type="button" disabled={!boardId || !roles || busy} onClick={() => void applyBoard()}>Apply palette</button></>}
        {message && <p role="status">{message}</p>}
        <ul>{saved.map(palette => <li key={palette.name}><button type="button" onClick={() => { setEdited(palette.roles); setName(palette.name); setMessage('Palette loaded into the editor.'); }}>{palette.name}</button></li>)}</ul>
      </section>
    </div>
  );
}
