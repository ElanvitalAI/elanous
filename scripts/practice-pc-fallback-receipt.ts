import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { evaluatePracticePcFallback } from '../src/release/practice-pc-fallback.js';

try {
  const [evidencePath, inventoryPath] = process.argv.slice(2);
  if (!evidencePath) {
    throw new Error('Usage: bun scripts/practice-pc-fallback-receipt.ts <observations.json> [inventory.yaml]');
  }
  const policy = parse(await readFile(new URL('../graphs/policies/practice-pc-fallback.yaml', import.meta.url), 'utf8'));
  const vmIds = inventoryPath ? parse(await readFile(inventoryPath, 'utf8'))?.vmIds : undefined;
  if (inventoryPath && vmIds === undefined) throw new Error('Inventory must declare vmIds');
  const events = JSON.parse((await readFile(evidencePath, 'utf8')).replace(/^\uFEFF/, ''));
  if (!Array.isArray(events)) throw new Error('Expected a JSON array of observations');
  const verdict = evaluatePracticePcFallback({ ...policy, vmIds }, events);
  console.log(JSON.stringify(verdict, null, 2));
  process.exitCode = verdict.outcome === 'pending' ? 1 : 0;
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 2;
}
