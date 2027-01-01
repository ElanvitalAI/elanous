/**
 * PHONE-ACTIONS-ONE-LIST — the one list of what a button may do: one file per action, those that came with Elanous (graphs/actions) and the person's own
 * (`actions` in the folder of this Elanous). The phone page, the share sheet, a widget, Shortcuts and a rule read this list and run by the one door in run.ts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { nexusRootDir } from '../nexus/paths.js';
import { defaultGraphsDir } from '../self-implement/graphs-dir.js';
import { isIP } from 'node:net';
import type { DirectOwnCall } from './own-calls.js';
import { isPublicOwnCallAddress } from './own-calls.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { listInstalledPlugins } from '../plugins/install/plugin-install.js';
import { loadPluginManifestFromDir } from '../plugins/core/manifest.js';
import { studioActions } from './studio-declaration.js';
import type { OwnCall } from './own-calls.js';

export interface SendOutCall extends DirectOwnCall {
  readonly fixed: Readonly<Record<string, string>>;
  readonly inputs: readonly string[];
}
/** What an action can do itself. `work` is a sentence for Elanous: the only one that can reach outside, so only a kind that asks may have it. */
export type ActionRun = { readonly open: string } | { readonly do: 'ask' | 'keep' | 'status' | 'next-meeting' | 'texts.add' | 'clipboard.put' } | { readonly transform: { readonly ko: string; readonly en: string } } | { readonly work: { readonly ko: string; readonly en: string } } | { readonly call: OwnCall | SendOutCall };
/** Which kinds run at once, and what each may do. The kind decides the consent; a file that does more than its kind says is refused. */
const PLAIN = { look: ['open', 'status', 'next-meeting'], keep: ['keep', 'texts.add'], 'own-device': ['open', 'clipboard.put'], ask: ['ask', 'transform'] } as const;
export const ASKS_FIRST = ['send-out', 'money', 'delete', 'secret'] as const;
export type ActionKind = keyof typeof PLAIN | (typeof ASKS_FIRST)[number];
export const ACTION_ICONS = ['questionmark.bubble', 'checkmark.circle', 'tray.and.arrow.down', 'bubble.left', 'chart.bar'] as const;
export interface Action { readonly id: string; readonly title: { readonly ko: string; readonly en: string }; readonly kind: ActionKind; readonly run: ActionRun; readonly takes?: readonly string[]; readonly order?: number; readonly sentence?: { readonly ko: string; readonly en: string }; readonly icon?: string; readonly from?: string; readonly fromKo?: string }
export const asksFirst = (kind: ActionKind): boolean => (ASKS_FIRST as readonly string[]).includes(kind);

const both = (value: unknown): { ko: string; en: string } | null => {
  const { ko, en } = (value ?? {}) as { ko?: unknown; en?: unknown };
  return typeof ko === 'string' && ko.trim() && typeof en === 'string' && en.trim() ? { ko: ko.trim(), en: en.trim() } : null;
};
const textMap = (value: unknown): Readonly<Record<string, string>> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  return entries.every(([key, item]) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) && typeof item === 'string' && !/[\r\n]/.test(item))
    ? Object.fromEntries(entries) : null;
};
function sendOutOf(value: unknown): SendOutCall | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => !['address', 'method', 'fixed', 'inputs', 'secretHeaders'].includes(key))
    || typeof row.address !== 'string' || typeof row.method !== 'string' || !/^[A-Z]+$/.test(row.method)) return null;
  let url: URL;
  try { url = new URL(row.address); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (isIP(url.hostname) && !isPublicOwnCallAddress(url.hostname))) return null;
  const fixed = textMap(row.fixed ?? {}), secretHeaders = row.secretHeaders === undefined ? undefined : textMap(row.secretHeaders);
  const inputs = row.inputs;
  if (!fixed || (secretHeaders === null) || !Array.isArray(inputs) || inputs.some(item => typeof item !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(item)) || new Set(inputs).size !== inputs.length) return null;
  return { url: url.toString(), method: row.method, headers: {}, fixed, ...(secretHeaders ? { secretHeaders } : {}), inputs: [...inputs] };
}
function runOf(value: unknown): ActionRun | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const direct = row.call !== undefined && Object.keys(row).length === 1 ? sendOutOf(row.call) : row.address !== undefined ? sendOutOf(row) : null;
  if (direct) return { call: direct };
  if (Object.keys(value).length !== 1) return null;
  const { open, do: does, work, call, transform } = value as { open?: unknown; do?: unknown; work?: unknown; call?: unknown; transform?: unknown }, sentence = both(work), instruction = both(transform);
  if (instruction) return { transform: instruction };
  if (call && typeof call === 'object' && !Array.isArray(call)) {
    const c = call as Record<string, unknown>;
    if (typeof c.host !== 'string' || typeof c.secretRef !== 'string' || !/^own-call\.[a-f0-9-]+$/.test(c.secretRef) || !['POST', 'PUT', 'PATCH'].includes(String(c.method))) return null;
    try { const url = new URL(`https://${c.host}`); if (url.host !== c.host || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null; } catch { return null; }
    if (!c.values || typeof c.values !== 'object' || Array.isArray(c.values) || !Object.values(c.values).every((v) => typeof v === 'string')) return null;
    if (!Array.isArray(c.blanks) || !c.blanks.every((v) => typeof v === 'string' && v.length > 0) || new Set(c.blanks).size !== c.blanks.length || c.blanks.some((v) => Object.hasOwn(c.values as object, v))) return null;
    return { call: { host: c.host, secretRef: c.secretRef, method: c.method as OwnCall['method'], values: c.values as Record<string, string>, blanks: c.blanks as string[] } };
  }
  if (typeof open === 'string') return /^\/app\/(?:[a-zA-Z0-9_-]+\/)*$/.test(open) ? { open } : null; // a screen of this app and nothing else
  if (does === 'ask' || does === 'keep' || does === 'status' || does === 'next-meeting' || does === 'texts.add' || does === 'clipboard.put') return { do: does };
  return sentence && { work: sentence };
}
function actionOf(text: string): Action | null {
  const row = parse(text) as Record<string, unknown> | null, title = both(row?.title), run = runOf(row?.run), kind = row?.kind as ActionKind;
  if (row?.version !== 'action@1' || typeof row.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(row.id) || !title || !run) return null;
  const fits = ('do' in run && (run.do === 'texts.add' || run.do === 'clipboard.put') && row.id !== run.do) ? false : 'call' in run ? kind === 'send-out' : 'work' in run ? asksFirst(kind) : Object.hasOwn(PLAIN, kind) && (PLAIN[kind as keyof typeof PLAIN] as readonly string[]).includes('open' in run ? 'open' : 'transform' in run ? 'transform' : run.do);
  if (row.icon !== undefined && (typeof row.icon !== 'string' || !(ACTION_ICONS as readonly string[]).includes(row.icon))) return null;
  const sentence = both(row.sentence);
  const share = (kind === 'ask' && sentence || (kind === 'keep' && 'do' in run && run.do === 'texts.add') || (kind === 'own-device' && 'do' in run && run.do === 'clipboard.put')) && Array.isArray(row.takes) && row.takes.every((v) => typeof v === 'string') && typeof row.order === 'number' && Number.isFinite(row.order)
    ? { ...(sentence ? { sentence } : {}), takes: row.takes as string[], order: row.order } : {};
  // One that says what it takes, but not all of it, would stand as a button that does something else.
  if (!('takes' in share) && ['takes', 'order', 'sentence'].some((one) => row[one] !== undefined)) return null;
  return fits ? { id: row.id, title, kind, run, ...share, ...(typeof row.icon === 'string' ? { icon: row.icon } : {}) } : null;
}

export interface ActionFolders { readonly ours: string; readonly mine: string }
export const actionFolders = (): ActionFolders => ({ ours: join(defaultGraphsDir(), 'actions'), mine: join(nexusRootDir(), 'actions') });

/** Every action, and the names of the files that are none. An action of the person never takes the place of one that came with Elanous. */
export function readActions(folders?: ActionFolders): { readonly actions: readonly Action[]; readonly broken: readonly string[] } {
  const { ours, mine } = folders ?? actionFolders();
  const actions: Action[] = [], broken: string[] = [];
  for (const dir of [ours, ...(existsSync(mine) ? [mine] : [])]) for (const name of readdirSync(dir).filter((one) => /\.ya?ml$/.test(one)).sort()) {
    let action: Action | null = null;
    try { action = actionOf(readFileSync(join(dir, name), 'utf8')); } catch { /* unreadable: named below */ }
    if (action && !actions.some((one) => one.id === action.id)) actions.push(action); else broken.push(name);
  }
  if (!folders) {
    const root = elanousStateRoot(), ledgerPath = join(root, 'plugins', 'installed.json');
    const ledger: unknown = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, 'utf8')) : [];
    if (!Array.isArray(ledger) || !ledger.every(row => row && typeof row.name === 'string' && typeof row.market === 'string' && typeof row.version === 'string')) throw new Error('invalid plugin ledger');
    for (const plugin of listInstalledPlugins(root)) {
    if (!ledger.some(row => row.name === plugin.name && row.market === plugin.market && row.version === plugin.version)) continue;
    try {
      const manifest = loadPluginManifestFromDir(plugin.path, { id: plugin.name, version: plugin.version, allowClaudeManifest: true }).manifest;
      if (!manifest.studio || manifest.studioActions === undefined) continue;
      for (const action of studioActions(manifest.studioActions, manifest.studio.id, manifest.studio.name.en, `${plugin.market}:${plugin.name}`, manifest.studio.name.ko)) {
        if (actions.some(one => one.id === action.id)) broken.push(action.id); else actions.push(action);
      }
    } catch { broken.push(`studio:${plugin.name}`); }
    }
  }
  return { actions, broken };
}
/** Offered only beside a thing that is shared (share-door.ts): alone it has nothing to work on. */
export const forShared = (action: Action): boolean => action.takes !== undefined;
/** What leaves this computer: never what an action does. */
export function listActions(folders?: ActionFolders) {
  const { actions, broken } = readActions(folders);
  return { actions: actions.filter((one) => !forShared(one)).map(({ id, title, kind, from, fromKo, run, icon }) => ({ id, title: from ? { ko: `${title.ko} · ${fromKo ?? from}`, en: `${title.en} · ${from}` } : title, kind, ...(from ? { from } : {}), ...(icon ? { icon } : {}), ...('call' in run ? { blanks: 'inputs' in run.call ? run.call.inputs : run.call.blanks ?? [] } : {}) })), broken };
}
