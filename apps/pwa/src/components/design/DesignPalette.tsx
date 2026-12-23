'use client';

import { useState } from 'react';
import { paletteContrastWarnings, paletteToRoles, type PaletteRoles } from '../../../../../src/design/palette-roles';

const BUNDLES = {
  Paper: ['#FFFFFF', '#F2F2F2', '#181818', '#CCCCCC', '#3059A3'],
  Night: ['#171923', '#282C39', '#FFFFFF', '#727789', '#92B4FF'],
} as const;

export function DesignPalette({ onApply, disabled = false }: { onApply: (roles: PaletteRoles) => Promise<void>; disabled?: boolean }) {
  const [text, setText] = useState<string>(BUNDLES.Paper.join(', '));
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  let roles: PaletteRoles | null = null;
  let invalid = '';
  try { roles = paletteToRoles(text.trim().split(/[\s,;]+/)); } catch (e) { invalid = e instanceof Error ? e.message : 'Invalid palette.'; }
  const warnings = roles ? paletteContrastWarnings(roles) : [];
  const apply = async () => {
    if (!roles || saving || disabled) return;
    if (warnings.length && !confirming) { setConfirming(true); return; }
    setSaving(true); setError('');
    try { await onApply(roles); setConfirming(false); } catch (e) { setError(e instanceof Error ? e.message : 'Could not save palette.'); } finally { setSaving(false); }
  };
  return <section data-el="design.palette" className="space-y-3 rounded-xl border border-border p-4">
    <h2 className="font-semibold">Theme and palette</h2>
    <label>Bundle <select data-el="design.palette.bundle" defaultValue="Paper" onChange={e => { setText(BUNDLES[e.target.value as keyof typeof BUNDLES].join(', ')); setConfirming(false); }}>
      {Object.keys(BUNDLES).map(name => <option key={name}>{name}</option>)}
    </select></label>
    <label className="block">Five HEX colors: background, surface, text, border, accent
      <textarea data-el="design.palette.hex" value={text} onChange={e => { setText(e.target.value); setConfirming(false); }} className="block w-full border p-2" />
    </label>
    {invalid && <p role="alert">{invalid}</p>}
    {roles && <dl data-el="design.palette.roles">{Object.entries(roles).map(([name, value]) => <div key={name}><dt className="inline">{name}: </dt><dd className="inline">{value}</dd></div>)}</dl>}
    {warnings.length > 0 && <div data-el="design.palette.warnings" role="alert">{warnings.map(w => <p key={w}>{w}</p>)}</div>}
    {confirming && <p data-el="design.palette.confirm">These colors may be hard to read. Confirm to apply anyway.</p>}
    {error && <p role="alert">{error}</p>}
    <button type="button" data-el="design.palette.apply" disabled={!roles || disabled || saving} onClick={() => void apply()} className="rounded border px-3 py-2">{confirming ? 'Confirm and apply' : 'Apply'}</button>
    {confirming && <button type="button" onClick={() => setConfirming(false)}>Cancel</button>}
  </section>;
}
