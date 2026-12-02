// NEXUS · world guide · single-PC adapter — one person ⊕ one local supervisor on one machine (desktop · laptop · a member's PC).
// No federation files exist there. The same Elan code must still run: every need goes to the local supervisor, a proposal over
// the caps goes to the person, the result goes to the parent (else the local supervisor). Source = an optional small YAML
// (`{ person, supervisor, hosts? }`) · absent = the defaults below. Pure.
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { PARENT, SIGNAL_KINDS, type SignalKind, type SignalRoute, type WorldModel } from '../model.js';

export interface SinglePcSource { readonly person?: string; readonly supervisor?: string }
export const SINGLE_PC_DEFAULTS = { person: 'USER', supervisor: 'LOCAL' } as const;

export function buildSinglePcModel(text: string | null): { model: WorldModel; errors: string[] } {
  const errors: string[] = [];
  let src: SinglePcSource = {};
  if (text) try { const y = parse(text) as unknown; if (y && typeof y === 'object') src = y as SinglePcSource; } catch (e) { errors.push(`yaml: ${e instanceof Error ? e.message : String(e)}`); }
  const person = (typeof src.person === 'string' && src.person.trim() ? src.person : SINGLE_PC_DEFAULTS.person).trim().toUpperCase();
  const sup = (typeof src.supervisor === 'string' && src.supervisor.trim() ? src.supervisor : SINGLE_PC_DEFAULTS.supervisor).trim().toUpperCase();
  const signals = {} as Record<SignalKind, SignalRoute>;
  for (const k of SIGNAL_KINDS) signals[k] = k === 'proposal.over-cap' ? { owner: person, subscribers: [sup], basis: 'single-pc: the person decides over-cap' }
    : k === 'result.done' ? { owner: PARENT, subscribers: [], basis: "single-pc: the elan's parent", fallback: sup }
    : { owner: sup, subscribers: [], basis: 'single-pc: the local supervisor' };
  const hash = createHash('sha256').update(`single-pc\0${text ?? '<default>'}`, 'utf8').digest('hex');
  return { errors, model: { schema: 'world-model/1', adapter: 'single-pc', sourceHash: hash, sources: [{ name: 'single-pc', hash: text === null ? null : hash }],
    coordinator: person,
    actors: [
      { id: person, class: 'person', area: 'the machine owner · last decision', answers: 'yes', slaMin: 240, up: null },
      { id: sup, class: 'agent', area: 'local supervisor · resources · health · results', answers: 'budget', slaMin: 5, up: person },
    ],
    signals, capsules: [{ id: 'local', host: 'local', runtime: 'inline', costClass: 'free' }], secretScopes: [], limits: { 'guide.max_age_min': 30 }, contracts: [] } };
}
