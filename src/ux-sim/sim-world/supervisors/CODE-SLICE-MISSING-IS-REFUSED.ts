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
  // Exercise refusal separately so the diagnostic includes both expectation and observation.
  for (const fixture of [
    { name: 'missing', source: shipped.replace(sliceBlock, '') },
    { name: 'empty-list', source: shipped.replace(sliceBlock, 'code_slice: []\n') },
    { name: 'empty-table', source: shipped.replace(sliceBlock, 'code_slice: {}\n') },
  ]) {
    const parsed = parseHeteroBodyContract(fixture.source);
    if (!('errors' in parsed) || !parsed.errors.some(e => e.includes('code_slice'))) {
      return fail('code-slice-fixture-not-refused', {
        fixture: fixture.name,
        expected: 'an error containing code_slice',
        observed: 'errors' in parsed ? parsed.errors : {
          codeSlice: parsed.contract.codeSlice,
          members: parsed.contract.members,
        },
      });
    }
  }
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
  // A separate table specifies both row contents and takeover order.
  const tableFixture = [
    'code_slice:',
    '  child-harness:',
    '    state: on',
    '    order: 2',
    '    launch: "launch child"',
    '    needs: "child needs"',
    '  subagent:',
    '    state: on',
    '    order: 1',
    '    launch: "launch subagent"',
    '    needs: "subagent needs"',
    '  claude-acp:',
    '    state: registered',
    '    order: 3',
    '    launch: "launch acp"',
    '    needs: "acp needs"',
    '    why: "awaiting readiness"',
    '    proof: "acp-scene"',
    '',
  ].join('\n');
  const fixtureTableParsed = parseHeteroBodyContract(shipped.replace(sliceBlock, tableFixture));
  const expectedTable = {
    codeSlice: ['subagent', 'child-harness'],
    members: [
      ['subagent', 'on', 1, 'launch subagent', 'subagent needs', null, null, null],
      ['child-harness', 'on', 2, 'launch child', 'child needs', null, null, null],
      ['claude-acp', 'registered', 3, 'launch acp', 'acp needs', 'awaiting readiness', 'acp-scene', null],
    ],
  };
  const observedTable = 'contract' in fixtureTableParsed ? {
    codeSlice: fixtureTableParsed.contract.codeSlice,
    members: fixtureTableParsed.contract.members.map(m =>
      [m.body, m.state, m.order, m.launch, m.needs, m.why ?? null, m.proof ?? null, m.conditions ?? null]),
  } : fixtureTableParsed;
  if (JSON.stringify(observedTable) !== JSON.stringify(expectedTable)) {
    return fail('table-fixture-members-mismatch', { expected: expectedTable, observed: observedTable });
  }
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
