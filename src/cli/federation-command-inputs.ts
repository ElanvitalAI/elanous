import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { WorkspaceConfig } from '../els/workspace-config.js';
import type { ObservedPane } from '../federation/up-plan.js';

export const REPO = resolve(import.meta.dir, '../..');

interface UpPolicyFile { keepSpaces: string[]; openGapSec: number; openGapHighLoadSec: number; loadThreshold: number; servicesSeed: Record<string, { launchd: string }> }
export function parseFederationUpPolicy(text: string): UpPolicyFile {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || raw.version !== 1) throw new Error('federation-up policy: version must be 1');
  const num = (k: string) => { const v = raw[k]; if (typeof v !== 'number' || v < 0) throw new Error(`federation-up policy: ${k} must be a number ≥ 0`); return v; };
  const keep = raw.keep_spaces;
  if (!Array.isArray(keep) || !keep.every(x => typeof x === 'string')) throw new Error('federation-up policy: keep_spaces must be a list of space names');
  const seed = raw.services_seed;
  if (!seed || typeof seed !== 'object' || Array.isArray(seed) || !Object.values(seed).every(v => typeof v === 'string')) throw new Error('federation-up policy: services_seed must map a name to a launchd label');
  return { keepSpaces: keep as string[], openGapSec: num('open_gap_sec'), openGapHighLoadSec: num('open_gap_high_load_sec'), loadThreshold: num('load_threshold'),
    servicesSeed: Object.fromEntries(Object.entries(seed as Record<string, string>).map(([k, v]) => [k, { launchd: v }])) };
}
export const loadPolicy = () => parseFederationUpPolicy(readFileSync(join(REPO, 'graphs', 'policies', 'federation-up.yaml'), 'utf8'));

type Listing = { hosts?: { name: string; reach: string }[]; workspaces?: { id: string; name: string; host?: string }[]; panes?: (ObservedPane & { cwd?: string; address?: string })[] };

export async function liveListing(): Promise<Listing> {
  const { elsFederationDoors } = await import('./els-cli.js');
  const r = await elsFederationDoors.list();
  if (r.exitCode !== 0) throw new Error(`els ls: ${r.message}`);
  const parsed = JSON.parse(r.message) as Listing;
  // a pane row names its workspace by name and carries the space id in its address `host:w…/t…/p…`
  parsed.panes = (parsed.panes ?? []).map(p => ({ ...p, workspaceId: /:(w[0-9a-f]+)\//.exec(p.address ?? '')?.[1] ?? p.workspaceId }));
  return parsed;
}

export function readDeclaration(path?: string): { path?: string; config?: WorkspaceConfig; errors: string[]; warnings: string[]; raw?: Record<string, unknown> | null } {
  const wc = require('../els/workspace-config.js') as typeof import('../els/workspace-config.js');
  const file = path ?? wc.findWorkspaceFile(process.cwd(), homedir());
  if (!file || !existsSync(file)) return { errors: ['no federation.yaml (elanous config dir) — eln federation export > it first'], warnings: [] };
  const text = readFileSync(file, 'utf8');
  return { path: file, ...wc.parseWorkspaceConfig(text, file, homedir()), raw: parse(text) as Record<string, unknown> | null };
}
