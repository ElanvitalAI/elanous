import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseReadinessContract, readinessContractPath } from './contract.js';

export function checklist(kind?: string, md = false, text = readFileSync(readinessContractPath(), 'utf8')) {
  const { contract, errors } = parseReadinessContract(text);
  if (!contract) throw new Error(errors.join(' · '));
  const { kinds, checks } = parse(text);
  if (kind && !Object.hasOwn(kinds, kind)) throw new Error(`Unknown readiness kind: ${kind}`);
  const rows = [['Kind', 'Item', 'Probe', 'Threshold', 'Ledger key', 'Who fixes', 'How']];
  for (const name of kind ? [kind] : Object.keys(kinds)) {
    for (const id of kinds[name].requires) {
      const { probe, pass, owner, fix } = checks[id];
      if (!pass || !owner || !fix) throw new Error(`Incomplete checklist item: ${id}`);
      const threshold = pass.replace('max_patch_lag', String(contract.maxPatchLag)).replace('pod_min_gb', contract.podMinGb + ' GiB');
      rows.push([name, id, probe, threshold, 'meta.readiness.passed', owner, fix]);
    }
    const life = contract.lifecycle?.get(name);
    if (life) rows.push([name, 'freshness', 'lifecycleBlocks', `Age ≤ ${life.verdictMaxAgeS}s`, 'meta.readiness.at',
      'GUARDIAN', `Refresh the verdict, then ${life.onNotReady} if still not ready`]);
  }
  if (!md) return rows.map(row => row.join('\t')).join('\n');
  rows.splice(1, 0, rows[0]!.map(() => '---'));
  return rows.map(row => '| ' + row.map(cell => cell.replaceAll('|', '\\|')).join(' | ') + ' |').join('\n');
}
