'use client';

// DESIGN-THEME-APPLIES — the ONE place where a board's colors are chosen: every bundled theme as a card in its own colors (one press
// applies it), then the person's own five colors, which can be saved and loaded again (DESIGN-PALETTE-SAVE-SCOPE).

import { useEffect, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_BOARDS_API, listDesignThemes, type DesignTheme } from '@/lib/design/design-boards-client';
import { withProject } from '@/lib/design/design-project';
import { paletteContrastWarnings, paletteToRoles, type PaletteRoles } from '../../../../../src/design/palette-roles';

const BUNDLES = {
  Paper: ['#FFFFFF', '#F2F2F2', '#181818', '#CCCCCC', '#3059A3'],
  Night: ['#171923', '#282C39', '#FFFFFF', '#727789', '#92B4FF'],
} as const;
const FIRST_THEMES = 12;

/** The saved file keeps its five names (src/design/palette-store.ts); a board has background and surface apart. */
type SavedRoles = Readonly<Record<'primary' | 'secondary' | 'accent' | 'surface' | 'text', string>>;
const toSaved = (r: PaletteRoles): SavedRoles => ({ primary: r['--accent'], secondary: r['--border'], accent: r['--accent'], surface: r['--bg'], text: r['--fg'] });
const fromSaved = (r: SavedRoles): string => [r.surface, r.surface, r.text, r.secondary, r.accent].join(', ');

export interface DesignPaletteProps {
  onApply: (roles: PaletteRoles) => Promise<void>;
  /** Applies one bundled theme. Absent: only the person's own colors are offered. */
  onTheme?: (id: string) => Promise<void>;
  client?: Pick<DaemonClient, 'fetchResponse'>;
  disabled?: boolean;
}

export function DesignPalette({ onApply, onTheme, client, disabled = false }: DesignPaletteProps) {
  const t = useWords();
  const [themes, setThemes] = useState<readonly DesignTheme[] | null>([]);
  const [all, setAll] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState<string>(BUNDLES.Paper.join(', '));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'user' | 'project'>('user');
  const [saved, setSaved] = useState<readonly { name: string; roles: SavedRoles }[]>([]);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!client || !onTheme) return;
    let live = true;
    void listDesignThemes(client).then((rows) => { if (live) setThemes(rows); });
    return () => { live = false; };
    // The list is the same for every board: read once for this client.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  let roles: PaletteRoles | null = null;
  let invalid = '';
  try { roles = paletteToRoles(text.trim().split(/[\s,;]+/)); } catch (e) { invalid = e instanceof Error ? e.message : 'Invalid palette.'; }
  const warnings = roles ? paletteContrastWarnings(roles) : [];
  const run = async (work: () => Promise<void>) => {
    setSaving(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : t("Could not save the colors.")); } finally { setSaving(false); }
  };
  const apply = async () => {
    if (!roles || saving || disabled) return;
    if (warnings.length && !confirming) { setConfirming(true); return; }
    await run(async () => { await onApply(roles!); setConfirming(false); setChosen(null); });
  };
  const palettes = (action: 'save-palette' | 'load-palettes') => run(async () => {
    if (!client) return;
    const response = await client.fetchResponse(withProject(DESIGN_BOARDS_API), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, scope, ...(action === 'save-palette' ? { name, roles: toSaved(roles!) } : {}) }),
    });
    const body = await response.json();
    if (!response.ok || body.ok !== true || !Array.isArray(body.palettes)) throw new Error(body.reason || t("Could not read the saved colors."));
    setSaved(body.palettes);
    setMessage(action === 'save-palette' ? t("Colors saved.") : body.palettes.length ? t("Choose one of the saved colors.") : t("No saved colors yet."));
  });
  // Several themes share their colors, so only the one pressed here is marked.
  const shown = themes === null ? [] : all ? themes : themes.slice(0, FIRST_THEMES);
  const button = 'rounded border border-border px-3 py-1.5 text-sm disabled:opacity-50';
  return <section data-el="design.palette" className="space-y-4 rounded-xl border border-border p-4">
    <h2 className="font-semibold">{t("Theme and colors")}</h2>
    {onTheme && themes === null && <p role="status" className="text-sm">{t("The themes could not be read.")}</p>}
    {onTheme && shown.length > 0 && <>
      <ul data-el="design.palette.themes" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {shown.map((theme) => <li key={theme.id}>
          <button type="button" data-el={`design.palette.theme.${theme.id}`} aria-pressed={chosen === theme.id} disabled={disabled || saving}
            onClick={() => void run(async () => { await onTheme(theme.id); setChosen(theme.id); })}
            style={{ background: theme.swatch.bg, color: theme.swatch.fg }}
            className="flex w-full flex-col items-start gap-2 rounded-lg border border-border p-3 text-left disabled:opacity-60 aria-pressed:ring-2 aria-pressed:ring-primary">
            <span className="text-lg font-semibold" style={{ fontFamily: theme.fonts.display }} aria-hidden>{t("Aa")}</span>
            <span aria-hidden className="h-2 w-10 rounded-full" style={{ background: theme.swatch.accent }} />
            <span className="w-full truncate text-xs">{theme.name}</span>
          </button>
        </li>)}
      </ul>
      {themes !== null && themes.length > FIRST_THEMES && <button type="button" data-el="design.palette.all" aria-expanded={all} className={button} onClick={() => setAll(!all)}>
        {all ? t("Show fewer") : t('Show all {count}', { count: themes.length })}
      </button>}
    </>}
    <details open={!onTheme || undefined} className="space-y-3 text-sm">
      <summary className="cursor-pointer font-medium">{t("My own colors")}</summary>
      <label className="block">{t("Start from")} <select data-el="design.palette.bundle" defaultValue="Paper" className="rounded border border-border bg-background p-1" onChange={e => { setText(BUNDLES[e.target.value as keyof typeof BUNDLES].join(', ')); setConfirming(false); }}>
        {Object.keys(BUNDLES).map(bundle => <option key={bundle}>{bundle}</option>)}
      </select></label>
      <label className="block">{t("Five colors: background, surface, text, border, accent")}
        <textarea data-el="design.palette.hex" value={text} onChange={e => { setText(e.target.value); setConfirming(false); }} className="mt-1 block w-full rounded border border-border bg-background p-2" />
      </label>
      {invalid && <p role="alert">{invalid}</p>}
      {roles && <dl data-el="design.palette.roles" className="flex flex-wrap gap-3">{Object.entries(roles).map(([role, value]) => <div key={role} className="flex items-center gap-1"><span aria-hidden className="h-4 w-4 rounded-full border border-border" style={{ background: value }} /><dt className="inline">{role}: </dt><dd className="inline">{value}</dd></div>)}</dl>}
      {warnings.length > 0 && <div data-el="design.palette.warnings" role="alert">{warnings.map(w => <p key={w}>{w}</p>)}</div>}
      {confirming && <p data-el="design.palette.confirm">{t("These colors may be hard to read. Press again to apply them anyway.")}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" data-el="design.palette.apply" disabled={!roles || disabled || saving} onClick={() => void apply()} className={button}>{confirming ? t("Apply anyway") : t("Apply")}</button>
        {confirming && <button type="button" className={button} onClick={() => setConfirming(false)}>{t("Cancel")}</button>}
      </div>
      {client && <div className="flex flex-wrap items-center gap-2">
        <input data-el="design.palette.name" aria-label={t("Name")} placeholder={t("Name")} value={name} onChange={e => setName(e.target.value)} className="rounded border border-border bg-background p-1" />
        <select data-el="design.palette.scope" aria-label={t("Where to save")} value={scope} onChange={e => { setScope(e.target.value as 'user' | 'project'); setSaved([]); setMessage(''); }} className="rounded border border-border bg-background p-1">
          <option value="user">{t("For me")}</option><option value="project">{t("This project")}</option>
        </select>
        <button type="button" data-el="design.palette.save" disabled={!roles || !name.trim() || saving} className={button} onClick={() => void palettes('save-palette')}>{t("Save")}</button>
        <button type="button" data-el="design.palette.load" disabled={saving} className={button} onClick={() => void palettes('load-palettes')}>{t("Saved colors")}</button>
        {message && <span role="status">{message}</span>}
        {saved.map(palette => <button key={palette.name} type="button" className={button} onClick={() => { setText(fromSaved(palette.roles)); setName(palette.name); setConfirming(false); }}>{palette.name}</button>)}
      </div>}
    </details>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>;
}
