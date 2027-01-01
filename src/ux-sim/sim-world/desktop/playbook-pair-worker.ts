// External process for the pair scene. The cut happens at the filesystem boundary, before publication.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const [root, windows, mac, mode] = process.argv.slice(2);
if (!root || !windows || !mac) throw new Error('missing fixture arguments');
if (mode === 'cut') {
  const link = fs.linkSync;
  fs.linkSync = (...args) => {
    fs.writeSync(1, 'before-link\n');
    process.kill(process.pid, 'SIGSTOP');
    return link(...args);
  };
  syncBuiltinESMExports();
}
const { PlaybookRunner, createPlaybookRoute } = await import('../../../kit/test-playbooks/index.js');
const runner = new PlaybookRunner({ root, stateRoot: `${root}/state` });
const door = createPlaybookRoute({ runner, authorize: () => true });
const response = await door(new Request('http://door/v1/playbooks/pairs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ windows, mac }) }));
if (!response) throw new Error('pair route missing');
console.log(JSON.stringify({ status: response.status, body: await response.json() }));
