// PROMISE-KEPT-OFFICE-HELPDESK-LOCATION-RESOLVE — Resolve desktop helpdesk location phrases via scoped world ledger
import { join } from 'node:path';
import { resolveDesktopHelpdeskLocation } from '../../../desktop/office-job.js';
import type { ResolutionObservation } from '../../../office/helpdesk-location-resolver.js';
import { applyOffice } from '../../../resource-ledger/office-roster.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-OFFICE-HELPDESK-LOCATION-RESOLVE',
    title: 'Resolve desktop helpdesk location phrases via scoped world ledger',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'resource-ledger', 'events.jsonl');
      const getPath = () => ledgerPath;

      applyOffice({ op: 'add-group', id: 'west-lab', tags: ['west-lab'] }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-west-1', group: 'west-lab', role: 'sub-captain' }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-group', id: 'north-bay', tags: ['shared-bay'] }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-north-1', group: 'north-bay', role: 'member' }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-group', id: 'south-bay', tags: ['shared-bay'] }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-south-1', group: 'south-bay', role: 'member' }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-group', id: 'mega-lab', tags: ['mega-lab'] }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-mega-0', group: 'mega-lab', role: 'sub-captain' }, 'org-a', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-mega-1', group: 'mega-lab', role: 'member' }, 'org-a', ledgerPath);
      // Foreign org group with same tag must stay isolated from org-a.
      applyOffice({ op: 'add-group', id: 'foreign-west', tags: ['west-lab'] }, 'org-b', ledgerPath);
      applyOffice({ op: 'add-device', id: 'dev-foreign-1', group: 'foreign-west', role: 'member' }, 'org-b', ledgerPath);

      const observations: ResolutionObservation[] = [];
      const observe = (event: ResolutionObservation) => {
        observations.push(event);
        ctx.recorder.event('office.location.verdict', event);
      };

      const resolved = await resolveDesktopHelpdeskLocation(
        { scope: 'org-a', sentence: 'Please check the west lab.' },
        observe,
        getPath,
      );
      if (JSON.stringify(resolved) !== JSON.stringify({ kind: 'resolved', deviceIds: ['dev-west-1'], groupIds: ['west-lab'] })) {
        return simWorldFailure(JSON.stringify(resolved), 'Resolved target mismatch');
      }

      const ambiguous = await resolveDesktopHelpdeskLocation(
        { scope: 'org-a', sentence: 'Check the shared bay' },
        observe,
        getPath,
      );
      if (JSON.stringify(ambiguous) !== JSON.stringify({ kind: 'pick-card', reason: 'ambiguous', groupIds: ['north-bay', 'south-bay'] })) {
        return simWorldFailure(JSON.stringify(ambiguous), 'Ambiguous pick card mismatch');
      }

      const noMatch = await resolveDesktopHelpdeskLocation(
        { scope: 'org-a', sentence: 'Please check the west hall' },
        observe,
        getPath,
      );
      if (
        noMatch.kind !== 'pick-card' ||
        noMatch.reason !== 'no-match' ||
        noMatch.groupIds[0] !== 'west-lab' ||
        noMatch.groupIds.includes('foreign-west')
      ) {
        return simWorldFailure(JSON.stringify(noMatch), 'No-match nearest groups mismatch');
      }

      const confirm = await resolveDesktopHelpdeskLocation(
        { scope: 'org-a', sentence: 'Check the mega lab' },
        observe,
        getPath,
      );
      if (JSON.stringify(confirm) !== JSON.stringify({ kind: 'confirm-card', reason: 'policy-max', groupIds: ['mega-lab'], deviceCount: 2 })) {
        return simWorldFailure(JSON.stringify(confirm), 'Policy-max confirm card mismatch');
      }

      if (observations.length !== 4 || observations.some(o => Object.keys(o).sort().join(',') !== 'devices,groups,kind')) {
        return simWorldFailure(JSON.stringify(observations), 'Observation shape mismatch');
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4 });
      return { ok: true };
    },
  },
];
