// OFFICE-HELPDESK-CIM-DIAG — desktop SimKit scenes.
// Synthetic CIM + event facts are injected at diagnoseOfficeCim (the real entry).
// Mutation: OFFICE_HELPDESK_CIM_DIAG=off → ranked scene returns no findings → RED.
import { diagnoseOfficeCim, cimDiagEventCap, type CimDiagFacts, type CimEventFact } from '../../../office/helpdesk-cim-diag.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

function events(n: number, errors = false): CimEventFact[] {
  const rows: CimEventFact[] = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      logName: i % 2 === 0 ? 'System' : 'Application',
      eventId: 1000 + i,
      level: errors && i < 3 ? 2 : 4,
      provider: 'OfficeDiag',
      message: `synthetic event ${i}`,
      evidenceId: `ev-event-${i}`,
    });
  }
  return rows;
}

const HEALTHY: CimDiagFacts = {
  printers: [{ name: 'Office-Printer', printerStatus: 3, workOffline: false, evidenceId: 'ev-prn-ok' }],
  services: [{ name: 'Spooler', state: 'Running', startMode: 'Auto', evidenceId: 'ev-svc-ok' }],
  adapters: [{ name: 'Ethernet', status: 'Up', evidenceId: 'ev-nic-ok' }],
  events: events(4),
};

const RANKED: CimDiagFacts = {
  printers: [{ name: 'Office-Printer', printerStatus: 7, workOffline: true, evidenceId: 'ev-prn-off' }],
  services: [{ name: 'Spooler', state: 'Stopped', startMode: 'Auto', evidenceId: 'ev-svc-stop' }],
  adapters: [{ name: 'Ethernet', status: 'Down', evidenceId: 'ev-nic-down' }],
  events: events(6, true),
};

function assertRanked(facts: CimDiagFacts): SimWorldScenarioOutcome {
  const diag = diagnoseOfficeCim(facts);
  if (diag.findings.length < 3) {
    return simWorldFailure(
      `expected >=3 ranked findings, got ${diag.findings.length}`,
      'cim-diag-unranked',
    );
  }
  const ranks = diag.findings.map((f) => f.rank);
  const expected = ranks.map((_, i) => i + 1);
  if (ranks.join(',') !== expected.join(',')) {
    return simWorldFailure(`ranks ${ranks.join(',')} != ${expected.join(',')}`, 'cim-diag-unranked');
  }
  for (const row of diag.findings) {
    if (row.evidenceIds.length === 0) {
      return simWorldFailure(`${row.code} has no evidence id`, 'cim-diag-unranked');
    }
  }
  const codes = diag.findings.map((f) => f.code);
  if (codes[0] !== 'printer-offline' || codes[1] !== 'service-stopped' || codes[2] !== 'adapter-down') {
    return simWorldFailure(`rank order ${codes.join(',')}`, 'cim-diag-unranked');
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-HELPDESK-CIM-DIAG',
    title: 'CIM diagnose ranks printer, service, and adapter findings with evidence ids',
    engines: ['legacy'],
    async run(ctx) {
      const ranked = diagnoseOfficeCim(RANKED);
      const healthy = diagnoseOfficeCim(HEALTHY);
      // Mutation OFFICE_HELPDESK_CIM_DIAG=off: ranking is off, so a broken office
      // returns no findings. That is the RED this scene exists to catch.
      if (ranked.findings.length === 0) {
        return simWorldFailure('ranking produced no findings for a broken office', 'cim-diag-unranked');
      }
      if (healthy.findings.length !== 0 || healthy.partial) {
        return simWorldFailure('healthy facts must produce zero findings', 'cim-diag-unranked');
      }
      const out = assertRanked(RANKED);
      ctx.recorder.event('office.helpdesk.cim-diag', {
        findings: diagnoseOfficeCim(RANKED).findings.length,
      });
      return out;
    },
  },
  {
    id: 'OFFICE-HELPDESK-CIM-DIAG-EVENT-DENIED',
    title: 'Event log access denied yields a partial diagnosis with a reason',
    engines: ['legacy'],
    async run() {
      const diag = diagnoseOfficeCim({
        ...RANKED,
        events: [],
        eventLogDenied: { reason: 'event-log-access-denied' },
      });
      if (!diag.partial || diag.partialReason !== 'event-log-access-denied') {
        return simWorldFailure(
          `partial=${diag.partial} reason=${diag.partialReason ?? 'none'}`,
          'cim-diag-denied-swallowed',
        );
      }
      if (diag.findings.length < 3) {
        return simWorldFailure('CIM findings dropped when the event log was denied', 'cim-diag-denied-swallowed');
      }
      if (diag.findings.some((f) => f.code === 'event-errors')) {
        return simWorldFailure('error events reported without a log', 'cim-diag-denied-swallowed');
      }
      return { ok: true };
    },
  },
  {
    id: 'OFFICE-HELPDESK-CIM-DIAG-EVENT-CAP',
    title: 'A huge event log is capped to the window and still ranks',
    engines: ['legacy'],
    async run() {
      const cap = cimDiagEventCap();
      const huge = events(cap * 20, true);
      const diag = diagnoseOfficeCim({ ...RANKED, events: huge });
      if (diag.eventWindow !== cap) {
        return simWorldFailure(
          `window ${diag.eventWindow} != cap ${cap}`,
          'cim-diag-uncapped',
        );
      }
      const errors = diag.findings.find((f) => f.code === 'event-errors');
      if (!errors || errors.evidenceIds.length > cap) {
        return simWorldFailure('error evidence exceeded the cap', 'cim-diag-uncapped');
      }
      if (diag.findings.length < 3) {
        return simWorldFailure('cap dropped CIM findings', 'cim-diag-uncapped');
      }
      return { ok: true };
    },
  },
];
