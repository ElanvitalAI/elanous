// Presentation facts come only from the local private member session and the member service.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readTuiMemberSession, tuiMemberSessionPath, type TuiMemberSession } from '../tui/member-session-contract.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { openToOthers } from '../platform/private-mode.js';
import { inWindowsCredentialRoot } from '../platform/windows-credential-root.js';
import { FEATURE_VIEWER_FRESH_MS, FEATURE_VIEWER_OFFLINE_MS, FEATURE_VIEWER_REQUEST_MS, FEATURE_VIEWER_RETRY_MS } from './feature-viewer-policy.js';
import { readMemberFunctionAvailability, type MemberFunctionAvailability } from './closed-member-functions.js';
export { FEATURE_VIEWER_FRESH_MS, FEATURE_VIEWER_RETRY_MS } from './feature-viewer-policy.js';

export interface LocalFeatureViewer { member: boolean; company: boolean; memberUntil?: number; memberId?: string; functions: readonly MemberFunctionAvailability[] }
const digest = (session: TuiMemberSession) => createHash('sha256').update(session.nexusUrl).update('\0').update(session.sessionToken).digest('hex');

export function createFeatureViewerSource(options: {
  configDir: string;
  session?: () => TuiMemberSession | undefined;
  fetch?: typeof fetch;
  now?: () => number;
}) {
  const clock = options.now ?? Date.now;
  const session = options.session ?? (() => readTuiMemberSession(tuiMemberSessionPath(options.configDir, process.env.ELANOUS_MEMBER_SESSION_FILE), 0, { allowDesktop: true })); // 출처: inspect the existing private session envelope even if its token expired while offline.
  const path = join(options.configDir, 'feature-member-cache.json');
  let companyKey: string | undefined;
  let verifiedMember: { key: string; id: string } | undefined;
  let last: { key: string; at: number; ttl: number; value: LocalFeatureViewer } | undefined;
  const inflight = new Map<number, Promise<LocalFeatureViewer>>();
  let activeKey: string | undefined;
  let generation = 0; // 출처: first session generation starts at zero.

  function cachedUntil(key: string): number | undefined {
    try {
      const st = lstatSync(path);
      if (!st.isFile() || st.isSymbolicLink() || openToOthers(st.mode) || (process.platform === 'win32' && !inWindowsCredentialRoot(path, { configDir: options.configDir })) || (process.getuid && st.uid !== process.getuid())) return undefined;
      const saved = JSON.parse(readFileSync(path, 'utf8')) as { key?: unknown; at?: unknown };
      return saved.key === key && typeof saved.at === 'number' && saved.at <= clock() && clock() - saved.at <= FEATURE_VIEWER_OFFLINE_MS ? saved.at + FEATURE_VIEWER_OFFLINE_MS : undefined;
    } catch { return undefined; }
  }
  const closedFunctions = (): readonly MemberFunctionAvailability[] => readMemberFunctionAvailability(undefined);
  function current(): LocalFeatureViewer {
    const s = session();
    if (!s) { companyKey = undefined; verifiedMember = undefined; return { member: false, company: false, functions: closedFunctions() }; }
    const key = digest(s);
    const memberUntil = cachedUntil(key);
    const functions = last?.key === key ? last.value.functions : closedFunctions();
    return { member: memberUntil !== undefined, company: memberUntil !== undefined && companyKey === key, functions, ...(memberUntil === undefined ? {} : { memberUntil }),
      ...(memberUntil !== undefined && verifiedMember?.key === key ? { memberId: verifiedMember.id } : {}) };
  }
  function save(key: string): void {
    const tmp = join(options.configDir, `.feature-member-${randomUUID()}.json`);
    try { writeFileSync(tmp, JSON.stringify({ key, at: clock() }), { mode: 0o600, flag: 'wx' }); renameSync(tmp, path); }
    catch { try { unlinkSync(tmp); } catch { /* no temporary file */ } }
  }
  async function refresh(): Promise<LocalFeatureViewer> {
    const s = session();
    const key = s ? digest(s) : undefined;
    if (key !== activeKey) { activeKey = key; generation++; last = undefined; companyKey = undefined; verifiedMember = undefined; }
    if (!s || !key) return { member: false, company: false, functions: closedFunctions() };
    const attempt = generation;
    if (last && clock() >= last.at && clock() - last.at < last.ttl) return last.value.memberUntil !== undefined && last.value.memberUntil <= clock() ? { member: false, company: false, functions: closedFunctions() } : last.value;
    const pending = inflight.get(attempt);
    if (pending) return pending;
    const sameSession = () => { const latest = session(); return generation === attempt && !!latest && digest(latest) === key; };
    const remember = (value: LocalFeatureViewer, ttl: number) => {
      if (!sameSession()) return current();
      last = { key, at: clock(), ttl, value };
      return value;
    };
    const request = (async () => {
      try {
        const response = await (options.fetch ?? fetch)(new URL('/v1/members/org-code', s.nexusUrl), {
          headers: { authorization: `Bearer ${s.sessionToken}`, accept: 'application/json' },
          credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(FEATURE_VIEWER_REQUEST_MS),
        });
        if (!sameSession()) return current();
        if (response.status === 401 || response.status === 403) { // 출처: member-service authentication rejection.
          companyKey = undefined; verifiedMember = undefined; try { unlinkSync(path); } catch { /* absent */ }
          return remember({ member: false, company: false, functions: closedFunctions() }, FEATURE_VIEWER_RETRY_MS);
        }
        if (!response.ok) throw new Error('member service unavailable');
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || typeof (data as { memberId?: unknown }).memberId !== 'string' || !(data as { memberId: string }).memberId.trim()
          || !Array.isArray((data as { memberships?: unknown }).memberships)) throw new Error('invalid member response');
        if (!sameSession()) return current();
        const memberships = (data as { memberships: unknown[] }).memberships;
        companyKey = memberships.some(row => !!row && typeof row === 'object' && (row as { companyLogin?: unknown }).companyLogin === true) ? key : undefined;
        verifiedMember = { key, id: (data as { memberId: string }).memberId };
        save(key);
        return remember({ member: true, company: companyKey === key, memberId: verifiedMember.id, memberUntil: clock() + FEATURE_VIEWER_OFFLINE_MS, functions: readMemberFunctionAvailability(data) }, FEATURE_VIEWER_FRESH_MS);
      } catch {
        if (!sameSession()) return current();
        companyKey = undefined;
        verifiedMember = undefined;
        return remember(current(), FEATURE_VIEWER_RETRY_MS);
      }
    })();
    inflight.set(attempt, request);
    try { return await request; } finally { if (inflight.get(attempt) === request) inflight.delete(attempt); }
  }
  // One daemon watcher signals account changes; it never sends credentials to subscribers.
  function watchSession(onChange: () => void, watchDirectory: typeof watch = watch): () => void {
    const path = tuiMemberSessionPath(options.configDir, process.env.ELANOUS_MEMBER_SESSION_FILE);
    let previous = session();
    let key = previous ? digest(previous) : undefined;
    try {
      const watcher = watchDirectory(dirname(path), { persistent: false }, (_event, name) => {
        if (name && String(name) !== basename(path)) return;
        previous = session();
        const next = previous ? digest(previous) : undefined;
        if (next !== key) { key = next; try { onChange(); } catch { /* A subscriber must not stop the watcher. */ } }
      });
      watcher.on('error', () => {});
      return () => watcher.close();
    } catch { return () => {}; }
  }
  return { current, refresh, watchSession };
}

const sources = new Map<string, ReturnType<typeof createFeatureViewerSource>>();
export function localFeatureViewerSource() {
  const configDir = getElanousConfigDir();
  let source = sources.get(configDir);
  if (!source) { source = createFeatureViewerSource({ configDir }); sources.set(configDir, source); }
  return source;
}
