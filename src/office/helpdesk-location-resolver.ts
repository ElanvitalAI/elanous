import rawPolicy from '../../graphs/policies/office-helpdesk-location.yaml';
import { debug } from '../debug/log.js';
import { listOffice } from '../resource-ledger/office-roster.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { mayWrite } from '../resource-ledger/world-types.js';

/** OFFICE-DEVICE-GROUP-LEDGER owns storage, authorization and membership.
 * The caller supplies its authenticated user/org scope, never a sentence-derived scope. */
export interface DeviceGroup {
  readonly id: string;
  readonly tags: readonly string[];
  readonly deviceIds: readonly string[];
}
export interface DeviceGroupLedgerPort {
  readGroups(scope: string): Promise<{ scope: string; groups: readonly DeviceGroup[] }>;
}
export type LocationResolution =
  | { kind: 'resolved'; deviceIds: string[]; groupIds: string[] }
  | { kind: 'pick-card'; reason: 'ambiguous' | 'no-match'; groupIds: string[] }
  | { kind: 'confirm-card'; reason: 'policy-max'; groupIds: string[]; deviceCount: number }
  | { kind: 'needs-human'; reason: 'ledger-unavailable' | 'invalid-input' | 'empty-group' };
export type ResolutionObservation = { kind: LocationResolution['kind']; groups: number; devices: number };

function limit(value: unknown, ceiling: unknown): number {
  if (typeof ceiling !== 'number' || !Number.isSafeInteger(ceiling) || ceiling < 1) throw new Error('Invalid location policy limit');
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid location policy value');
  return Math.min(ceiling, Math.max(1, Math.floor(value)));
}
export function locationPolicy() {
  return {
    maxAutomaticDevices: limit(rawPolicy.maxAutomaticDevices, rawPolicy.limits.maxAutomaticDevices),
    maxSuggestions: limit(rawPolicy.maxSuggestions, rawPolicy.limits.maxSuggestions),
    maxSentenceChars: limit(rawPolicy.maxSentenceChars, rawPolicy.limits.maxSentenceChars),
  };
}
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const contains = (sentence: string, tag: string) => tag.length > 0 && ` ${sentence} `.includes(` ${tag} `);
// Token overlap ranks near groups only; it never authorizes automatic resolution.
function proximity(sentence: string, tags: readonly string[]): number {
  const words = new Set(sentence.split(' '));
  return Math.max(0, ...tags.map(tag => {
    const parts = normalize(tag).split(' ').filter(Boolean);
    return parts.filter(word => words.has(word)).length / Math.max(1, parts.length);
  }));
}

/** Desktop helpdesk target entry. Resolution never dispatches work or grants confirmation.
 * Faces: counts-only observation; tag/policy verdict; pick/confirm/human handoff.
 * No secrets, sentences, tags, scope IDs or device IDs enter diagnostic events. */
export async function resolveHelpdeskLocation(
  request: { scope: string; sentence: string },
  ledger: DeviceGroupLedgerPort,
  observe: (event: ResolutionObservation) => void,
): Promise<LocationResolution> {
  const policy = locationPolicy();
  const finish = (result: LocationResolution, groups = 0, devices = 0) => {
    observe({ kind: result.kind, groups, devices });
    return result;
  };
  if (!request.scope.trim() || !request.sentence.trim() || request.sentence.length > policy.maxSentenceChars)
    return finish({ kind: 'needs-human', reason: 'invalid-input' });
  let groups: readonly DeviceGroup[];
  try {
    const snapshot = await ledger.readGroups(request.scope);
    if (snapshot.scope !== request.scope) throw new Error('Scope mismatch');
    groups = snapshot.groups;
    if (new Set(groups.map(g => g.id)).size !== groups.length || groups.some(g =>
      !g.id || !Array.isArray(g.tags) || !Array.isArray(g.deviceIds) ||
      g.tags.some(t => typeof t !== 'string') || g.deviceIds.some(id => typeof id !== 'string' || !id)))
      throw new Error('Invalid ledger snapshot');
  } catch {
    return finish({ kind: 'needs-human', reason: 'ledger-unavailable' });
  }
  const sentence = normalize(request.sentence);
  const matches = groups.filter(g => g.tags.some(tag => contains(sentence, normalize(tag))));
  if (!matches.length) {
    const nearest = [...groups].sort((a, b) => proximity(sentence, b.tags) - proximity(sentence, a.tags) || a.id.localeCompare(b.id));
    return finish({ kind: 'pick-card', reason: 'no-match', groupIds: nearest.slice(0, policy.maxSuggestions).map(g => g.id) }, groups.length);
  }
  if (matches.length > 1)
    return finish({ kind: 'pick-card', reason: 'ambiguous', groupIds: matches.map(g => g.id).sort() }, matches.length);
  const groupIds = [matches[0]!.id];
  const deviceIds = [...new Set(matches[0]!.deviceIds)].sort();
  if (!deviceIds.length) return finish({ kind: 'needs-human', reason: 'empty-group' }, 1);
  if (deviceIds.length > policy.maxAutomaticDevices)
    return finish({ kind: 'confirm-card', reason: 'policy-max', groupIds, deviceCount: deviceIds.length }, 1, deviceIds.length);
  return finish({ kind: 'resolved', deviceIds, groupIds }, 1, deviceIds.length);
}

/** Authorized, scoped adapter over OFFICE-DEVICE-GROUP-LEDGER (`office-group` and `office-device` rows). */
export function createWorldLedgerDeviceGroupPort(
  ledgerPath: () => string = resourceLedgerPath,
): DeviceGroupLedgerPort {
  return {
    async readGroups(scope: string) {
      if (typeof scope !== 'string' || !scope.trim()) throw new Error('Authorized scope required');
      const actors = listOffice(ledgerPath());
      const activeGroups = actors.filter(
        a => a.kind === 'office-group' && a.registered && a.declaredState !== 'off' && mayWrite(scope, a.owner),
      );
      const activeDevices = actors.filter(
        a => a.kind === 'office-device' && a.registered && a.declaredState !== 'off' && mayWrite(scope, a.owner),
      );
      const devicesByGroup = new Map<string, string[]>();
      for (const device of activeDevices) {
        const groupId = device.meta.groupId;
        if (typeof groupId !== 'string' || !groupId) continue;
        const list = devicesByGroup.get(groupId) ?? [];
        list.push(device.id);
        devicesByGroup.set(groupId, list);
      }
      const groups: DeviceGroup[] = activeGroups.map(g => ({
        id: g.id,
        tags: Array.isArray(g.meta.locationTags)
          ? g.meta.locationTags.filter((t): t is string => typeof t === 'string')
          : [],
        deviceIds: [...new Set(devicesByGroup.get(g.id) ?? [])].sort(),
      }));
      return { scope, groups };
    },
  };
}

/** Shipped desktop target flow entry: resolves a location phrase through the scoped world-ledger adapter. */
export async function resolveDesktopHelpdeskLocation(
  request: { scope: string; sentence: string },
  observe?: (event: ResolutionObservation) => void,
  ledgerPath: () => string = resourceLedgerPath,
): Promise<LocationResolution> {
  return resolveHelpdeskLocation(
    request,
    createWorldLedgerDeviceGroupPort(ledgerPath),
    event => {
      debug.log('office.helpdesk.location', 'verdict', event);
      observe?.(event);
    },
  );
}
