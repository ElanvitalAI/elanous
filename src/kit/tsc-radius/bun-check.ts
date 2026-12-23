// `bun check` of the pinned Bun in the place of a compiler script: same arguments, same output, same exit codes.
// Exit 70 without one diagnostic = it did not judge, so the caller goes on with the earlier compiler.
import { spawnSync } from 'node:child_process';
import { officialBun, serverBunPolicy } from '../server-bun/index.js';
import { checkHome } from './live.js';

const policy = serverBunPolicy(), bun = policy.check ? officialBun(policy.check, policy, checkHome()) : { why: 'off' };
if ('why' in bun) { console.error(`bun check: ${bun.why}`); process.exit(70); }
// --all: without it equal errors above 50 are folded into one line.
const run = spawnSync(bun.file, ['check', '--all', '--pretty', 'false', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(run.status ?? 70);
