import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadHeteroBodyContract, parseHandoffReference } from '../../src/kit/hetero-body/contract.js';
import { receiveHandoff } from '../../src/worker/child-work-graph.js';

const contextPath = process.env.ELANOUS_GRAPH_CONTEXT;
if (!contextPath) throw new Error('Missing graph context');
const { input } = await Bun.file(contextPath).json();
const ref = parseHandoffReference(input?.context?.handoff_ref);
if (!ref) throw new Error('Missing verified implementation handoff');
const handoff = receiveHandoff(loadHeteroBodyContract(), ref);
if (!handoff.verified) throw new Error(handoff.reasons.join('; '));

const testFile = input.ask;
const files = handoff.verified.manifest.files;
if (typeof testFile !== 'string' || !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.test\.[cm]?[jt]sx?$/.test(testFile) ||
    !files.some((file) => file.path === testFile)) {
  throw new Error('The focused test must be a relative test file included in the implementation handoff');
}
const { workdir, artifacts } = input.context;
for (const { path } of files) {
  const destination = join(workdir, path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, handoff.verified.readFile(path)!, { flag: 'wx' });
}

const result = Bun.spawnSync([process.execPath, 'test', `./${testFile}`], {
  cwd: workdir, stdout: 'pipe', stderr: 'pipe', timeout: 90_000, maxBuffer: 1_000_000,
});
const log = result.stdout.toString() + result.stderr.toString();
if (result.exitCode !== 0 || !/^\s*[1-9]\d* pass\s*$/m.test(log)) {
  console.log(JSON.stringify({ outcome: 'fail', evidence: log.slice(-4000) }));
} else {
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(artifacts, 'focused-test.txt'), log);
  writeFileSync(join(artifacts, 'verify.focused-test.artifact.json'), JSON.stringify({
    apiVersion: 'elanous/elan-artifact@1', id: 'verify.focused-test', kind: 'doc', title: 'Focused test results',
    path: 'focused-test.txt', producedBy: { elan: 'verify', template: 'focused-test', role: 'verifier' }, version: 1,
    facts: { testFile, exitCode: result.exitCode },
  }));
  console.log(JSON.stringify({ outcome: 'pass', evidence: 'focused-test.txt' }));
}
