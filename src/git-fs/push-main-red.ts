import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { raise, type IncidentIo } from '../kit/incident/index.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { activeBoardVersion } from '../ops-dashboard/current-version.js';
import { addItem, listChecklist } from '../release-loop/checklist.js';

export function reportMainRed(base: string, names: string[], incidents?: IncidentIo): string {
  const version = activeBoardVersion();
  const by = 'push-preflight';
  const io = incidents ?? liveIncidentIo(elanousStateRoot(), msgStoreMail(by));
  const policy = parse(readFileSync(new URL('../../graphs/policies/hand-pre-pr-ratchet-light.yaml', import.meta.url), 'utf8'));
  if (!/^[A-Za-z][\w.-]*$/.test(policy.mainRedOwner ?? '')) throw Error('Invalid mainRedOwner');
  const items = listChecklist(version).items;
  const ids: string[] = [];
  for (const name of new Set(names)) {
    const [ratchet] = name.split(' ');
    const id = 'MAIN-RED-' + ratchet!.toUpperCase() + '-' + createHash('sha256').update(name).digest('hex').slice(0, 16).toUpperCase();
    const existing = items.find(item => item.id === id);
    const owner = existing?.owner ?? policy.mainRedOwner;
    const detail = `${name} failed on merge base ${base}`;
    try {
      if (!existing) addItem(version, {
        id, owner, title: 'Repair ' + name, body: detail, priority: 'P1', dispatchKind: 'code',
        doneCriterion: `${name} passes on origin/main`,
        doneProof: { universe: 'test', command: `bun run scripts/ratchets/${ratchet}.ts` },
        source: by, origin: { by: 'generator', generator: by, purpose: 'work' },
      });
      if (!io || raise(io, { key: id, by, owner, detail, refs: ['cell:' + id] }, new Date()).outcome === 'refused')
        throw Error('Incident unavailable for ' + id);
      ids.push(id);
    } catch (error) {
      ids.push(id + ' handoff failed: ' + String(error).replace(/\s+/g, ' '));
    }
  }
  return ids.join(', ');
}
