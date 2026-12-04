// Child-process half of the 7-verb scene: a separate bun process booted with the harness env (ELANOUS_HARNESS_SPACE ·
// ELANOUS_HARNESS_BOUNDARY · a fake HOME) runs real commands through the real Bash tool (dispatchBash: boundary judgement
// → shell guardian gate → spawn). Prints one JSON line: [{ command, rejected, output }]. Driven by seven-verbs.sim.test.ts.

import { dispatchBash } from '../skills/tools/index.js';

const [cwd, commandsJson] = [process.argv[2]!, process.argv[3]!];
const commands = JSON.parse(commandsJson) as string[];
const results: Array<{ command: string; rejected: boolean; output: string }> = [];
for (const command of commands) {
  const r = await dispatchBash({ command, timeout: 30_000 }, { cwd });
  results.push({ command, rejected: /보호 구역 쓰기 거부|파괴적 작업 거부|격리 경계|denied by approval/.test(r.output), output: r.output.slice(0, 300) });
}
process.stdout.write(`${JSON.stringify(results)}\n`);
process.exit(0);
