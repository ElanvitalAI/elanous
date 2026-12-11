// CANVAS-HIRE-ELAN (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §6) — agent.yaml v3 `ports:` ⊕ `allow:` (what the hire
// wizard writes). Read by lintAgentYaml; the runtime reader is the `elan:` unit branch (WEAVE-ELAN-NODE).
//
//   ports:
//     body:    { role: <host-registry role axis value> }    # a role, never a host name · absent = Auto (kit:host-pick)
//     brain:   { model?: <catalog id the person picked>, effort?: low|medium|high }   # absent = Auto (pace routing)
//     browser: { session: machine|human }                   # browser-contract.yaml sessions · absent = no browser
//   allow:
//     skills: [<skill id>, …]
//
// Auto is «key omitted» — nothing in this file (or the wizard) ever writes a host name or a model id on its own;
// a model id appears only when the person picked one (E1: kept as written).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isObj, str } from './agent-yaml-values.js';

export const BRAIN_EFFORTS = ['low', 'medium', 'high'] as const;
export const BROWSER_SESSIONS = ['machine', 'human'] as const;
const SKILL_RE = /^[a-z0-9][a-z0-9:_./-]{0,127}$/u;
const MODEL_RE = /^[a-z0-9][a-z0-9:_./-]{0,127}$/iu;

export interface AgentPorts {
  readonly body?: { readonly role: string };
  readonly brain?: { readonly model?: string; readonly effort?: (typeof BRAIN_EFFORTS)[number] };
  readonly browser?: { readonly session: (typeof BROWSER_SESSIONS)[number] };
}
export interface AgentAllow { readonly skills: readonly string[] }

/** The host-registry role axis (graphs/policies/host-registry.yaml `axes.role.values`) — the only words a body port may name.
 *  null = the registry is missing or unreadable (a body port then fails the check — never «any word goes»). */
export function hostRoleValues(path = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'host-registry.yaml')): readonly string[] | null {
  try {
    if (!existsSync(path)) return null;
    const doc = parse(readFileSync(path, 'utf8')) as { axes?: { role?: { values?: unknown } } } | null;
    const values = doc?.axes?.role?.values;
    if (!Array.isArray(values)) return null;
    const roles = values.filter((v): v is string => typeof v === 'string');
    return roles.length ? roles : null;
  } catch { return null; }
}

const only = (value: Record<string, unknown>, keys: readonly string[], at: string, errors: string[]): void => {
  for (const k of Object.keys(value)) if (!keys.includes(k)) errors.push(`${at}.${k}: not a ${at} field (${keys.join(' · ')})`);
};

export function parseAgentPorts(raw: unknown, errors: string[], readRoles: () => readonly string[] | null = hostRoleValues): AgentPorts | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) { errors.push('ports: must be a map of body · brain · browser'); return null; }
  only(raw, ['body', 'brain', 'browser'], 'ports', errors);
  const out: { body?: AgentPorts['body']; brain?: AgentPorts['brain']; browser?: AgentPorts['browser'] } = {};
  if (raw.body !== undefined) {
    const b = raw.body;
    if (!isObj(b) || !str(b.role)) errors.push('ports.body: { role } — omit the key for Auto; a host name is never written');
    else {
      only(b, ['role'], 'ports.body', errors);
      const roles = readRoles();
      if (!roles) errors.push('ports.body.role: the host-registry role axis is unreadable here — a body role cannot be checked, pick Auto');
      else if (!roles.includes(str(b.role))) errors.push(`ports.body.role ${str(b.role)} is not a host-registry role (${roles.join(' · ')})`);
      else out.body = { role: str(b.role) };
    }
  }
  if (raw.brain !== undefined) {
    const b = raw.brain;
    if (!isObj(b) || (b.model === undefined && b.effort === undefined)) errors.push('ports.brain: { model?, effort? } — omit the key for Auto');
    else {
      only(b, ['model', 'effort'], 'ports.brain', errors);
      const model = b.model === undefined ? undefined : str(b.model);
      const effort = b.effort === undefined ? undefined : str(b.effort);
      if (model !== undefined && !MODEL_RE.test(model)) errors.push(`ports.brain.model ${JSON.stringify(b.model)} is not a catalog id`);
      if (effort !== undefined && !(BRAIN_EFFORTS as readonly string[]).includes(effort)) errors.push(`ports.brain.effort must be ${BRAIN_EFFORTS.join('|')}`);
      out.brain = { ...(model ? { model } : {}), ...(effort ? { effort: effort as (typeof BRAIN_EFFORTS)[number] } : {}) };
    }
  }
  if (raw.browser !== undefined) {
    const b = raw.browser;
    if (!isObj(b) || !(BROWSER_SESSIONS as readonly string[]).includes(str(b.session))) errors.push(`ports.browser: { session: ${BROWSER_SESSIONS.join('|')} }`);
    else { only(b, ['session'], 'ports.browser', errors); out.browser = { session: str(b.session) as (typeof BROWSER_SESSIONS)[number] }; }
  }
  return out;
}

export function parseAgentAllow(raw: unknown, errors: string[]): AgentAllow | null {
  if (raw === undefined || raw === null) return null;
  if (!isObj(raw)) { errors.push('allow: must be a map ({ skills })'); return null; }
  only(raw, ['skills'], 'allow', errors);
  const skills = raw.skills === undefined ? [] : raw.skills;
  if (!Array.isArray(skills) || skills.some((s) => typeof s !== 'string' || !SKILL_RE.test(s)) || new Set(skills).size !== skills.length) {
    errors.push('allow.skills: a list of distinct skill ids');
    return null;
  }
  return { skills: skills as string[] };
}
