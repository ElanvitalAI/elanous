import { readFile } from 'node:fs/promises';
import { evaluateWindowsPilot } from '../src/release/windows-pilot.js';

const path = process.argv[2];
if (!path) {
  console.error('Usage: bun scripts/windows-pilot-receipt.ts <observed-runs.json>');
  process.exitCode = 2;
} else {
  let input: unknown;
  try {
    input = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    console.error(`Could not read pilot observations: ${(error as Error).message}`);
    process.exitCode = 2;
  }
  if (process.exitCode !== 2) {
    const receipt = evaluateWindowsPilot(input);
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode = receipt.verdict === 'PASS' ? 0 : 1;
  }
}
