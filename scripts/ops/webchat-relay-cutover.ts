import { parse } from 'yaml';
import { checkRelayCutover } from '../../src/kit/ops-work/webchat-relay-cutover.js';

const [policyFile, observationFile, ...extraArgs] = Bun.argv.slice(2);

try {
  if (!policyFile || !observationFile || extraArgs.length) {
    throw new Error('Usage: bun scripts/ops/webchat-relay-cutover.ts <policy.yaml> <observation.json>');
  }
  const policy: unknown = parse(await Bun.file(policyFile).text());
  const observation: unknown = await Bun.file(observationFile).json();
  const verdict = checkRelayCutover(policy, observation, Date.now());
  console.log(JSON.stringify(verdict));
  process.exitCode = verdict.ready ? 0 : 1;
} catch (error) {
  console.log(JSON.stringify({ ready: false, blockers: [String(error)] }));
  process.exitCode = 2;
}
