// Declarative workspace v1: validation is deliberately side-effect free. Metadata is not authorization.
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { parseDocument, isMap, isSeq, isScalar } from 'yaml';
import { parseSpaceLead, type SpaceLeadDecl } from '../seat/space-lead.js';

export interface SeatConfig {
  readonly id: string; readonly role?: string; readonly description?: string;
  readonly runtime: string; readonly provider?: string; readonly model?: string; readonly profile?: string;
  readonly host: string; readonly cwd: string; readonly title: string;
  readonly tags: string[]; readonly capabilities: string[]; readonly languages: string[];
  readonly max_parallel: number; readonly remote: { readonly allowed: boolean; readonly hosts?: string[] };
  /** SPACE-ADVISOR — the coordinator this seat serves (role `advisor` requires it · must be a space coordinator). */
  readonly parent?: string;
  /** FEDERATION-DYNAMIC-HANDS — `tab: false` = a role declaration only (a duty seat such as JUD's veto): `eln federation up`
   *  never opens, reopens or moves a tab for it, and leaves a live one alone. */
  readonly tab?: false;
}
/** FEDERATION-DYNAMIC-HANDS (대표 12-01 22:0x «dynamic 한 손탭 내용은 별도로 표시») — hand tabs are not a static declaration:
 *  their count, hosts and models belong to the guardian's hand pool (DSP demand → guardian scale · graphs/triggers/hand-pool.yaml).
 *  up observes and reports them only · export writes the live hands into `snapshot` (reference only, never read back as a plan). */
export interface DynamicHandsDecl {
  /** Who owns the number (the scale's write owner) — a loop address, e.g. GUARDIAN. */
  readonly owner: string;
  /** The graph that opens / closes hands (graphs/triggers/<source>.yaml). */
  readonly source: string;
  /** min / max / step / budget (e.g. graphs/policies/burst-actuators.yaml#hand_pool). */
  readonly policy?: string;
  /** The model mix (e.g. graphs/policies/llm/hands.yaml). */
  readonly models?: string;
  /** The els space hand tabs live in (kept open by up even when empty). */
  readonly space?: string;
  /** Seat id globs that are hands (`*` only) — default ['HAND-*']. */
  readonly match: readonly string[];
  /** The live hands at the last export — reference only. */
  readonly snapshot?: Record<string, unknown>;
}
export interface HqStandbyDecl {
  readonly warm?: string;
  readonly cloud?: string;
}
export interface WorkspaceConfig {
  readonly version: 1; readonly root: string;
  readonly hq?: { readonly coordinator?: string; readonly authorityLocation?: string; readonly address?: string; readonly standby?: HqStandbyDecl };
  readonly hosts: Record<string, { ssh: string }>;
  readonly seats: Record<string, SeatConfig>;
  /** `lead` (SPACE-LEAD-HUMAN) — who leads the space: a tab (`llm`, the default) or a person (`human`). */
  readonly spaces: Record<string, { coordinator: string; seats: string[]; description?: string; lead?: SpaceLeadDecl }>;
  /** FEDERATION-ONE-SHOT-UP: resident services the federation needs (a launchd label each) — `eln federation up` checks them first. */
  readonly services?: Record<string, { readonly launchd: string }>;
  /** FEDERATION-ONE-SHOT-UP: loop agents (graphs/loop-agents/<id>) — the space their view tab lives in. A loop body is restored
   *  by its trigger registration, never by a seat tab; a seat id equal to a loop's id or address is never opened as a tab. */
  readonly loops?: Record<string, { readonly space: string }>;
  /** FEDERATION-DYNAMIC-HANDS — values another owner decides at run time; up never opens or closes them. */
  readonly dynamic?: { readonly hands?: DynamicHandsDecl };
}
export const DEFAULT_HAND_MATCH: readonly string[] = ['HAND-*'];

/** FEDERATION-DYNAMIC-HANDS: the hand ids in `dynamic.hands.snapshot.hands` (the live hands at the last export). Hands moved
 *  out of `seats:` into this section, so every reader of «the federation's declared seats» (owner validation · seat-mail
 *  trust) adds these — otherwise every hand not also in the seat registry stops being a valid owner / trusted sender. */
export function dynamicHandSeatIds(config: object | null | undefined): string[] {
  const rows = (((config as { dynamic?: unknown } | null | undefined)?.dynamic as WorkspaceConfig['dynamic'])?.hands?.snapshot as { hands?: unknown } | undefined)?.hands;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(r => (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' ? [(r as { id: string }).id.trim().toUpperCase()] : []))
    .filter(Boolean);
}

/** FEDERATION-DYNAMIC-HANDS: does `seat` match the declared hand globs (`dynamic.hands.match` · `*` only)? A hand the pool
 *  opened after the last export is not in the snapshot yet — the glob is the declaration. No `dynamic.hands` → false. */
export function isDynamicHandSeat(config: object | null | undefined, seat: string): boolean {
  const globs = ((config as { dynamic?: unknown } | null | undefined)?.dynamic as WorkspaceConfig['dynamic'])?.hands?.match;
  if (!globs) return false;
  const id = seat.trim().toUpperCase();
  return globs.some(g => new RegExp(`^${g.toUpperCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[A-Z0-9_-]+')}$`).test(id));
}
/** A seat id matches one of the hand globs (`*` = any run of characters · case-insensitive). */
export function isDynamicHandId(id: string, match: readonly string[] = DEFAULT_HAND_MATCH): boolean {
  return match.some(g => new RegExp(`^${g.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i').test(id));
}
type Row = Record<string, unknown>;
const record = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
// agy = Antigravity CLI hand tab (12-01 · HAND-CONTRACT §2a) — hand seats only, never a commander seat.
const runtime = ['eln', 'codex', 'claude', 'grok', 'agy', 'shell'];
const seatKeys = ['role','description','runtime','provider','model','profile','host','cwd','title','tags','capabilities','languages','max_parallel','remote','parent','tab'];
const roleKeys = ['description','runtime','provider','model','profile','capabilities','languages','max_parallel','remote'];
const secretKey = /^(token|password|secret|api_key)$/i;
const secretValue = /(?:sk-[a-zA-Z0-9_-]{12,}|ghp_[a-zA-Z0-9]+|xox[baprs]-[a-zA-Z0-9-]+|-----BEGIN|(?:^|\s)[A-Za-z0-9+/]{40,}={0,2}(?:$|\s))/;

export function parseWorkspaceConfig(text: string, path: string, home = process.env.HOME ?? '/'): { config?: WorkspaceConfig; errors: string[]; warnings: string[] } {
  const errors: string[] = []; const warnings: string[] = [];
  // Associate parsed objects with syntax nodes; repeated keys in different mappings retain their own location.
  const positions = new WeakMap<object, Map<string, number>>();
  let scope: object | undefined;
  let raw: unknown;
  try {
    if (path.endsWith('.json')) JSON.parse(text); // strict JSON (no comments, trailing commas, or YAML syntax)
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) throw doc.errors[0];
    raw = doc.toJS({ maxAliasCount: 0 });
    const index = (node: any, value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      if (isMap(node) && record(value)) {
        const entries = new Map<string, number>(); positions.set(value, entries);
        for (const pair of node.items) {
          if (!isScalar(pair.key) || typeof pair.key.value !== 'string') continue;
          const k = pair.key.value;
          entries.set(k, pair.key.range?.[0] ?? 0);
          index(pair.value, value[k]);
        }
      } else if (isSeq(node) && Array.isArray(value)) node.items.forEach((child, i) => index(child, value[i]));
    };
    index(doc.contents, raw);
  } catch (e) {
    const pos = (e as { pos?: number[] }).pos?.[0] ?? 0;
    return { errors: [`error: ${path}:${text.slice(0, pos).split('\n').length}: invalid syntax`], warnings };
  }
  const location = (key: string, object = scope): string => {
    const offset = object ? positions.get(object)?.get(key) : undefined;
    return `${path}:${text.slice(0, offset ?? 0).split('\n').length}`;
  };
  const bad = (key: string, what: string, object = scope) => errors.push(`error: ${what} (${location(key, object)})`);
  const inspect = (x: unknown, key = ''): void => {
    if (typeof x === 'string' && secretValue.test(x)) bad(key, 'looks like a secret — credentials stay in the credential store');
    if (Array.isArray(x)) x.forEach(v => inspect(v, key));
    else if (record(x)) Object.entries(x).forEach(([k,v]) => { if (secretKey.test(k)) bad(k, 'looks like a secret — credentials stay in the credential store', x); const old = scope; scope = x; inspect(v,k); scope = old; });
  };
  inspect(raw);
  if (!record(raw)) return { errors: [...errors, `error: ${path}: expected object`], warnings };
  const keys = (obj: Row, allowed: string[], ctx: string) => Object.keys(obj).forEach(k => { if (!allowed.includes(k)) bad(k, `unknown key "${k}" in ${ctx}`, obj); });
  scope = raw;
  keys(raw, ['version','root','hosts','roles','seats','spaces','hq','grids','org','services','loops','dynamic'], 'workspace');
  for (const k of ['hq', 'grids']) if (raw[k] !== undefined && !record(raw[k])) bad(k, `${k} must be an object`);
  if (raw.version !== 1) bad('version', `unsupported version ${JSON.stringify(raw.version)} (this els reads 1)`);
  const maps: Record<string, Row> = {};
  for (const k of ['hosts','roles','seats','spaces','services','loops']) { if (raw[k] !== undefined && !record(raw[k])) bad(k, `${k} must be an object`); maps[k] = record(raw[k]) ? raw[k] as Row : {}; }
  const rootBase = dirname(dirname(resolve(path)));
  if (raw.root !== undefined && (typeof raw.root !== 'string' || !raw.root || raw.root.includes('\0'))) bad('root', 'root must be a path');
  const rootText = typeof raw.root === 'string' && raw.root ? raw.root : rootBase;
  const root = resolve(rootBase, rootText === '~' ? home : rootText.startsWith('~/') ? join(home, rootText.slice(2)) : rootText);
  const hosts: Record<string, { ssh: string }> = {};
  for (const [name, value] of Object.entries(maps.hosts!)) {
    scope = maps.hosts;
    if (name === 'default') continue;
    if (name === 'local' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || !record(value)) { bad(name, `invalid host ${name}`); continue; }
    scope = value; keys(value, ['ssh'], `hosts.${name}`);
    if (typeof value.ssh !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.ssh)) bad(name, `hosts.${name}.ssh must be an SSH host name`);
    else hosts[name] = { ssh: value.ssh };
  }
  const hostExists = (h: string) => h === 'local' || Object.hasOwn(hosts, h);
  scope = maps.hosts; const defaultHost = maps.hosts!.default ?? 'local';
  if (typeof defaultHost !== 'string' || !hostExists(defaultHost)) bad('default', 'hosts.default must name a host');
  for (const [name, value] of Object.entries(maps.roles!)) { if (!record(value)) bad(name, `roles.${name} must be an object`); else keys(value, roleKeys, `roles.${name}`); }
  const seats: Record<string, SeatConfig> = {};
  for (const [id, value] of Object.entries(maps.seats!)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id) || !record(value)) { bad(id, `invalid seat ${id}`); continue; }
    scope = value; keys(value, seatKeys, `seats.${id}`);
    const role = typeof value.role === 'string' ? value.role : undefined;
    const defaults = role && record(maps.roles![role]) ? maps.roles![role] as Row : {};
    const s: Row = { ...defaults, ...value };
    for (const k of ['role','description','provider','model','profile','title','cwd']) if (s[k] !== undefined && (typeof s[k] !== 'string' || !(s[k] as string).trim() || (s[k] as string).includes('\0'))) bad(k, `seats.${id}.${k} must be a nonempty string`);
    if (s.runtime !== undefined && (typeof s.runtime !== 'string' || !runtime.includes(s.runtime))) bad('runtime', `seats.${id}.runtime must be one of ${runtime.join(', ')}`);
    for (const k of ['tags','languages','capabilities']) if (s[k] !== undefined && (!Array.isArray(s[k]) || !(s[k] as unknown[]).every(v => typeof v === 'string' && (k !== 'capabilities' || /^[a-z][a-z0-9-]{0,39}$/.test(v))))) bad(k, `seats.${id}.${k} must be a valid string array`);
    if (s.max_parallel !== undefined && (!Number.isSafeInteger(s.max_parallel) || (s.max_parallel as number) < 1)) bad('max_parallel', `seats.${id}.max_parallel must be a positive integer`);
    const remote = s.remote === undefined ? {} : s.remote;
    if (!record(remote)) { bad('remote', `seats.${id}.remote must be an object`); continue; }
    keys(remote, ['allowed','hosts'], `seats.${id}.remote`);
    if (remote.allowed !== undefined && typeof remote.allowed !== 'boolean') bad('allowed', `seats.${id}.remote.allowed must be boolean`);
    if (remote.hosts !== undefined && (!Array.isArray(remote.hosts) || !remote.hosts.every(h => typeof h === 'string' && hostExists(h)))) bad('hosts', `seats.${id}.remote.hosts must name declared hosts`);
    const host = typeof s.host === 'string' ? s.host : typeof defaultHost === 'string' ? defaultHost : 'local';
    if (!hostExists(host)) bad('host', `seat ${id} names unknown host ${host}`);
    if (host !== 'local' && remote.allowed !== true) bad('host', `seat ${id} has host ${host} but remote.allowed is false`);
    if (host !== 'local' && Array.isArray(remote.hosts) && !remote.hosts.includes(host)) bad('host', `seat ${id} host ${host} is not allowed by remote.hosts`);
    if (s.parent !== undefined && (typeof s.parent !== 'string' || !s.parent.trim())) bad('parent', `seats.${id}.parent must be a nonempty string`);
    if (s.tab !== undefined && typeof s.tab !== 'boolean') bad('tab', `seats.${id}.tab must be boolean (false = role declaration only · no tab)`);
    seats[id] = { id, ...(s.tab === false ? { tab: false as const } : {}), ...(typeof s.parent === 'string' && s.parent.trim() ? { parent: s.parent.trim() } : {}), ...(role ? { role } : {}), ...(typeof s.description === 'string' ? { description: s.description } : {}), runtime: typeof s.runtime === 'string' ? s.runtime : 'eln', ...(typeof s.provider === 'string' ? { provider: s.provider } : {}), ...(typeof s.model === 'string' ? { model: s.model } : {}), ...(typeof s.profile === 'string' ? { profile: s.profile } : {}), host, cwd: typeof s.cwd === 'string' ? (isAbsolute(s.cwd) ? s.cwd : resolve(root, s.cwd)) : join(root, 'seats', id), title: typeof s.title === 'string' ? s.title : id, tags: Array.isArray(s.tags) ? s.tags as string[] : [], capabilities: Array.isArray(s.capabilities) ? s.capabilities as string[] : [], languages: Array.isArray(s.languages) ? s.languages as string[] : [], max_parallel: typeof s.max_parallel === 'number' ? s.max_parallel : 1, remote: { allowed: remote.allowed === true, ...(Array.isArray(remote.hosts) ? { hosts: remote.hosts as string[] } : {}) } };
  }
  const spaces: WorkspaceConfig['spaces'] = {}; const placed = new Map<string, string>();
  for (const [name, value] of Object.entries(maps.spaces!)) {
    if (!name.trim() || !record(value)) { bad(name, `invalid space ${name}`); continue; }
    scope = value; keys(value, ['coordinator','seats','description','lead','kind'], `spaces.${name}`);
    if (value.kind !== undefined && (typeof value.kind !== 'string' || !['direct', 'federation', 'kingdom'].includes(value.kind))) bad('kind', `spaces.${name}.kind must be direct, federation or kingdom`);
    if (record(value.coordinator)) {
      const selector = value.coordinator;
      keys(selector, ['role', 'tag'], `spaces.${name}.coordinator`);
      if ((selector.role !== undefined && typeof selector.role !== 'string') || (selector.tag !== undefined && typeof selector.tag !== 'string') || (!selector.role && !selector.tag)) bad('coordinator', `spaces.${name}.coordinator requires role or tag`);
      else {
        const matched = Object.values(seats).filter(seat => (!selector.role || seat.role === selector.role) && (!selector.tag || seat.tags.includes(selector.tag as string)));
        if (matched.length !== 1) bad('coordinator', `spaces.${name}.coordinator selector must match exactly one seat`);
        else value.coordinator = matched[0]!.id;
      }
    }
    // FEDERATION-ONE-SHOT-UP: a space may have no coordinator seat (the hand pool HND · a loop-view space SUP) — `coordinator: ''`.
    if (value.coordinator === undefined || value.coordinator === null) value.coordinator = '';
    if (typeof value.coordinator !== 'string' || (value.coordinator !== '' && !Object.hasOwn(seats, value.coordinator))) { bad('coordinator', `spaces.${name}.coordinator is not a seat`); continue; }
    if (value.description !== undefined && typeof value.description !== 'string') bad('description', `spaces.${name}.description must be a string`);
    if (value.seats !== undefined && (!Array.isArray(value.seats) || !value.seats.every(x => typeof x === 'string'))) { bad('seats', `spaces.${name}.seats must be an array of seat ids`); continue; }
    const members = [...(value.coordinator ? [value.coordinator] : []), ...((value.seats ?? []) as string[]).filter(x => x !== value.coordinator)];
    for (const id of members) { if (!Object.hasOwn(seats,id)) bad('seats', `space ${name} references unknown seat ${id}`); else if (placed.has(id)) bad('seats', `seat ${id} is in two spaces: ${placed.get(id)} and ${name}`); else placed.set(id, name); }
    let lead: SpaceLeadDecl | undefined;
    if (value.lead !== undefined) { const parsed = parseSpaceLead(value.lead, `spaces.${name}`); if (parsed.error) bad('lead', parsed.error); else lead = parsed.lead; }
    spaces[name] = { coordinator: value.coordinator, seats: members, ...(typeof value.description === 'string' ? { description: value.description } : {}), ...(lead ? { lead } : {}) };
  }
  const services: Record<string, { launchd: string }> = {};
  for (const [name, value] of Object.entries(maps.services!)) {
    scope = maps.services;
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(name) || !record(value)) { bad(name, `invalid service ${name}`); continue; }
    scope = value; keys(value, ['launchd'], `services.${name}`);
    if (typeof value.launchd !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.launchd)) bad('launchd', `services.${name}.launchd must be a launchd label`);
    else services[name] = { launchd: value.launchd };
  }
  const loops: Record<string, { space: string }> = {};
  for (const [id, value] of Object.entries(maps.loops!)) {
    scope = maps.loops;
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || !record(value)) { bad(id, `invalid loop ${id}`); continue; }
    scope = value; keys(value, ['space'], `loops.${id}`);
    if (typeof value.space !== 'string' || !value.space.trim()) bad('space', `loops.${id}.space must name an els space`);
    else loops[id] = { space: value.space.trim() };
  }
  let dynamic: WorkspaceConfig['dynamic'];
  if (raw.dynamic !== undefined) {
    scope = raw;
    if (!record(raw.dynamic)) bad('dynamic', 'dynamic must be an object');
    else {
      const d = raw.dynamic; scope = d; keys(d, ['hands'], 'dynamic');
      if (d.hands !== undefined) {
        if (!record(d.hands)) bad('hands', 'dynamic.hands must be an object');
        else {
          const h = d.hands; scope = h;
          keys(h, ['owner', 'source', 'policy', 'models', 'space', 'match', 'snapshot'], 'dynamic.hands');
          const str = (k: string) => (typeof h[k] === 'string' && (h[k] as string).trim() ? (h[k] as string).trim() : undefined);
          for (const k of ['owner', 'source']) if (!str(k)) bad(k, `dynamic.hands.${k} is required (a nonempty string)`);
          for (const k of ['policy', 'models', 'space']) if (h[k] !== undefined && !str(k)) bad(k, `dynamic.hands.${k} must be a nonempty string`);
          if (h.match !== undefined && (!Array.isArray(h.match) || !h.match.length || !h.match.every(x => typeof x === 'string' && /^[A-Za-z0-9_*-]+$/.test(x)))) bad('match', 'dynamic.hands.match must be a nonempty list of seat id globs');
          if (h.snapshot !== undefined && h.snapshot !== null && !record(h.snapshot)) bad('snapshot', 'dynamic.hands.snapshot must be an object');
          if (str('owner') && str('source')) dynamic = { hands: {
            owner: str('owner')!, source: str('source')!,
            ...(str('policy') ? { policy: str('policy')! } : {}), ...(str('models') ? { models: str('models')! } : {}), ...(str('space') ? { space: str('space')! } : {}),
            match: Array.isArray(h.match) ? h.match as string[] : DEFAULT_HAND_MATCH,
            ...(record(h.snapshot) ? { snapshot: h.snapshot } : {}),
          } };
        }
      }
    }
  }
  let hq: WorkspaceConfig['hq'];
  if (record(raw.hq)) {
    const value = raw.hq; scope = value;
    keys(value, ['coordinator', 'authorityLocation', 'address', 'standby'], 'hq');
    let coordinator: string | undefined;
    const selector = value.coordinator;
    if (selector === undefined) { /* An empty HQ section remains reserved and does not designate anyone. */ }
    else if (!record(selector)) bad('coordinator', 'hq.coordinator requires a role or tag selector');
    else {
      keys(selector, ['role', 'tag'], 'hq.coordinator');
      if ((selector.role !== undefined && (typeof selector.role !== 'string' || !selector.role.trim())) ||
          (selector.tag !== undefined && (typeof selector.tag !== 'string' || !selector.tag.trim())) || (!selector.role && !selector.tag))
        bad('coordinator', 'hq.coordinator requires a role or tag selector');
      else {
        const matches = Object.values(seats).filter(seat => (!selector.role || seat.role === selector.role) && (!selector.tag || seat.tags.includes(selector.tag as string)));
        if (matches.length !== 1) bad('coordinator', 'hq.coordinator selector must match exactly one seat');
        else if (!placed.has(matches[0]!.id)) bad('coordinator', 'hq.coordinator seat must belong to a space');
        else if (matches[0]!.host !== 'local') bad('coordinator', 'hq.coordinator must be on the local server');
        else coordinator = matches[0]!.id;
      }
    }
    let authorityLocation: string | undefined;
    if (value.authorityLocation !== undefined) {
      if (typeof value.authorityLocation !== 'string' || !value.authorityLocation.trim() || value.authorityLocation.includes('\0')) bad('authorityLocation', 'hq.authorityLocation must be a nonempty string');
      else authorityLocation = value.authorityLocation.trim();
    }
    let address: string | undefined;
    if (value.address !== undefined) {
      if (typeof value.address !== 'string' || !value.address.trim() || value.address.includes('\0')) bad('address', 'hq.address must be a nonempty string');
      else address = value.address.trim();
    }
    let standby: HqStandbyDecl | undefined;
    if (value.standby !== undefined) {
      if (!record(value.standby)) bad('standby', 'hq.standby must be an object');
      else {
        scope = value.standby;
        keys(value.standby, ['warm', 'cloud'], 'hq.standby');
        let warm: string | undefined;
        let cloud: string | undefined;
        if (value.standby.warm !== undefined) {
          if (typeof value.standby.warm !== 'string' || !value.standby.warm.trim() || !hostExists(value.standby.warm.trim())) bad('warm', 'hq.standby.warm must name a declared host');
          else warm = value.standby.warm.trim();
        }
        if (value.standby.cloud !== undefined) {
          if (typeof value.standby.cloud !== 'string' || !value.standby.cloud.trim() || !hostExists(value.standby.cloud.trim())) bad('cloud', 'hq.standby.cloud must name a declared host');
          else cloud = value.standby.cloud.trim();
        }
        if (warm || cloud) standby = { ...(warm ? { warm } : {}), ...(cloud ? { cloud } : {}) };
        scope = value;
      }
    }
    if (coordinator || authorityLocation || address || standby) {
      hq = {
        ...(coordinator ? { coordinator } : {}),
        ...(authorityLocation ? { authorityLocation } : {}),
        ...(address ? { address } : {}),
        ...(standby ? { standby } : {}),
      };
    }
  }
  // SPACE-ADVISOR — an advisor serves exactly one space coordinator (its ladder parent).
  const coordinatorIds = new Set(Object.values(spaces).map((sp) => sp.coordinator));
  for (const seat of Object.values(seats)) {
    if (seat.role === 'advisor' && !seat.parent) { scope = seat as unknown as Row; bad('parent', `seats.${seat.id}.parent is required for role advisor`); }
    else if (seat.parent && !coordinatorIds.has(seat.parent)) { scope = seat as unknown as Row; bad('parent', `seats.${seat.id}.parent must name a space coordinator`); }
  }
  for (const id of Object.keys(seats)) if (!placed.has(id)) warnings.push(`warning: seat ${id} is defined but not placed in any space`);
  return { ...(errors.length ? {} : { config: { version: 1 as const, root, hosts, seats, spaces, ...(hq ? { hq } : {}), ...(Object.keys(services).length ? { services } : {}), ...(Object.keys(loops).length ? { loops } : {}), ...(dynamic ? { dynamic } : {}) } }), errors, warnings };
}

/** Project overrides user; never merge or accept an ambiguous pair. */
export function findWorkspaceFile(cwd: string, home: string): string | undefined {
  for (const dir of [join(cwd, '.elanous'), join(home, '.elanous')]) {
    const paths = ['federation.yaml', 'federation.json', 'workspace.yaml', 'workspace.json'].map(name => join(dir, name)).filter(existsSync);
    if (paths.length > 1) throw new Error(`multiple workspace declarations exist in ${dir} — keep one`);
    if (paths.length) return paths[0];
  }
  return undefined;
}
export function readWorkspaceFile(cwd: string, home: string) {
  const path = findWorkspaceFile(cwd, home);
  if (!path) return { path: undefined, text: '', errors: [], warnings: [], config: { version: 1 as const, root: cwd, hosts: {}, seats: {}, spaces: {} }, defaultSpace: basename(cwd) };
  const text = readFileSync(path, 'utf8');
  return { path, text, ...parseWorkspaceConfig(text, path, home) };
}
