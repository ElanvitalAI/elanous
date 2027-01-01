// What GUARDIAN's tick leaves behind (<agentHome>/last-tick.json): the report, and one line whose first number is the one its card names.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUARDIAN_ID } from '../../guardian-agent/body.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { compiledFirstKpi, ownTickKpiLine } from '../../loop-agent/v3/tick-kpi.js';
import { readPrescriptionLatency } from './flow-measures.js';

export function writeGuardianTick(root: string, at: string, report: object): void {
  const primary = compiledFirstKpi(GUARDIAN_ID);
  if (!primary) throw new Error('Guardian primary KPI is missing');
  const home = butlerHome(root, GUARDIAN_ID);
  mkdirSync(home, { recursive: true });
  const file = join(home, 'last-tick.json'), temporary = `${file}.${process.pid}.tmp`;
  // The number comes from the file its card names. 01-01: the minutes a prescription took (4) stood under the name of the minutes goals wait
  // for a seat (13,936, at most 600), so the line read as good.
  const cured = readPrescriptionLatency(root, Date.parse(at));
  writeFileSync(temporary, JSON.stringify({ ...report, at, kpiLine: `${ownTickKpiLine(primary, home, report)}${cured ? ` · prescriptions p50 ${cured.p50Min ?? '?'} min, verified ${cured.verified}, self-healed ${cured.selfHealed}` : ''}` }));
  renameSync(temporary, file);
}
