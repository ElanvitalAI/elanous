import { readFileSync } from 'node:fs';
import { runPublish } from '../../../../../scripts/release-loop/publish-node.js';
import { finishNode, readGraphContext } from '../../../../../scripts/release-loop/node-verdict.js';

// Run in a disposable process so both landing-freeze authorities and the graph context are isolated.
const root = process.cwd();
const { version } = readGraphContext().input;
const notes = readFileSync('release.md', 'utf8');
const branch = 'release-docs/' + version;
const result = runPublish((command, args) => {
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
  if (command === 'git' && args[0] === 'show') {
    if (args[1] === branch + ':release/public/docs/releases/' + version + '.md') return ok(notes);
    if (args[1] === branch + ':website/pages.json') return ok('{"pages":[]}');
  }
  if (command === 'bun' && args[2] === 'publish' && args.includes('--notes-file')) {
    const body = readFileSync(args[args.indexOf('--notes-file') + 1]!, 'utf8');
    if (body !== notes.slice(notes.indexOf('\n') + 1)) throw new Error('Wrong release body');
    return ok(JSON.stringify(process.argv[2] === 'unknown' ? { ok: false, error: 'publish response missing' } : { published: true, ok: process.argv[2] !== 'partial', tag: 'v' + version, assets: [] }));
  }
  throw new Error('Unexpected publish command');
}, root, undefined, root);
process.exitCode = finishNode('publish', version, result);
