import { dirname, join } from 'node:path';
import { defaultVerbCatalogPath } from './verb-catalog.js';
import { resolveInstance } from '../instance/resolve.js';
import { getTestStateRoot } from '../nexus/paths.js';
import type { GraphMemoryIdentity } from './graph-memory.js';
import { realpathSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { readTuiMemberSession, tuiMemberSessionPath, type TuiMemberSession } from '../tui/member-session-contract.js';

export const rememberUnit = join(dirname(defaultVerbCatalogPath()), 'remember.yaml');

// Only the shipped unit may open member memory. A graph id or handler name is not authority.
export function isRememberUnit(file: string): boolean {
  try {
    return realpathSync(file) === rememberUnit;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function rememberIdentity(memberId: string | undefined, root: string): GraphMemoryIdentity {
  if (!memberId) throw new Error('Remember requires a verified member session');
  const universe = getTestStateRoot() ? 'test' : resolveInstance({ explicitFlagRoot: root }).kind;
  return { memberId, universe, provenance: 'real' };
}

/** CLI graph runs receive the same official app-bound owner as dashboard routes.
 * Graph input is never an owner assertion. Other graph contracts stay anonymous. */
export async function resolveGraphCliVerifiedOwner(file: string, input?: Record<string, unknown>, deps: {
  readSession?: () => TuiMemberSession | undefined;
  resolveOwner?: (input: { nexusUrl: string; appSlug?: string; sessionToken?: string }) => Promise<{ id: string } | undefined>;
} = {}): Promise<string | undefined> {
  const graph: unknown = parseYaml(readFileSync(file, 'utf8'));
  const nodes = graph && typeof graph === 'object' && !Array.isArray(graph)
    ? (graph as { nodes?: unknown }).nodes : undefined;
  if (!isRememberUnit(file) && (!Array.isArray(nodes) || !nodes.some(node => node && typeof node === 'object'
    && typeof node.requires === 'string' && node.requires.startsWith('source-build.')))) return undefined;
  const session = (deps.readSession ?? (() => readTuiMemberSession(
    tuiMemberSessionPath(getElanousConfigDir(), process.env.ELANOUS_MEMBER_SESSION_FILE))))();
  if (!session || typeof input?.appSlug === 'string' && session.appSlug !== input.appSlug) return undefined;
  // #37875 graph-cli owner 바인딩 — 대시보드 경로 어댑터는 실행 시점에만 적재한다.
  // 정적 import 면 `elanous --help` 파싱만으로 plugin-route-adapter → block-dashboard 가 즉시 돈다
  // (index-lazy-registration DASHBOARD_EAGERLY_LOADED 빨강).
  const { resolveDashboardVerifiedOwner } = await import('../dashboard/plugin-route-adapter.js');
  const owner = await (deps.resolveOwner ?? resolveDashboardVerifiedOwner)(session);
  return owner?.id;
}
