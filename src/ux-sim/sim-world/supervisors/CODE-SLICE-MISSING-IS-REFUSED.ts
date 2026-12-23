import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HETERO_BODY_CONTRACT_PATH, loadHeteroBodyContract, parseHeteroBodyContract } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const shipped = readFileSync(HETERO_BODY_CONTRACT_PATH, 'utf8');
  const sliceBlock = /^code_slice:\n(?:[ #].*\n)+/m;
  if (!sliceBlock.test(shipped)) return fail('shipped-contract-missing-code-slice-block', { path: HETERO_BODY_CONTRACT_PATH });

  // 1. Missing code_slice must be refused with an error naming code_slice.
  const withoutSlice = shipped.replace(sliceBlock, '');
  const missingParsed = parseHeteroBodyContract(withoutSlice);
  if (!('errors' in missingParsed) || !missingParsed.errors.some(e => e.includes('code_slice'))) {
    return fail('missing-code-slice-not-refused', missingParsed);
  }

  const missingPath = join(ctx.universeRoot, 'hetero-body-missing-slice.yaml');
  writeFileSync(missingPath, withoutSlice);
  let loadError = '';
  try {
    loadHeteroBodyContract(missingPath);
  } catch (err) {
    loadError = (err as Error).message;
  }
  if (!loadError.includes('code_slice')) {
    return fail('load-missing-code-slice-not-refused', { loadError });
  }

  // Empty list / empty mapping must also be refused.
  for (const emptyValue of ['[]', '{}']) {
    const emptyParsed = parseHeteroBodyContract(shipped.replace(sliceBlock, `code_slice: ${emptyValue}\n`));
    if (!('errors' in emptyParsed) || !emptyParsed.errors.some(e => e.includes('code_slice'))) {
      return fail('empty-code-slice-not-refused', { emptyValue, emptyParsed });
    }
  }

  // 2. Old list form still parses and preserves order.
  const listParsed = parseHeteroBodyContract(shipped.replace(sliceBlock, 'code_slice: [subagent, child-harness]\n'));
  if (!('contract' in listParsed) || listParsed.contract.codeSlice.join(',') !== 'subagent,child-harness'
    || listParsed.contract.members.length !== 2 || listParsed.contract.members.some(m => m.state !== 'on')) {
    return fail('list-form-failed', listParsed);
  }

  // 3. New table (mapping) form still parses from the shipped contract.
  const tableParsed = parseHeteroBodyContract(shipped);
  if (!('contract' in tableParsed) || !tableParsed.contract.codeSlice.length || !tableParsed.contract.members.length) {
    return fail('table-form-failed', tableParsed);
  }

  ctx.recorder.event('code-slice-contract-checked', {
    missingErrorCount: missingParsed.errors.length,
    listCount: listParsed.contract.codeSlice.length,
    tableCount: tableParsed.contract.codeSlice.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CODE-SLICE-MISSING-IS-REFUSED',
  title: 'Missing code_slice is refused by name while list and table forms still parse',
  run,
}];
