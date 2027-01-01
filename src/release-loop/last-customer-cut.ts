import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = /^\d+\.\d+\.\d+$/;
const parts = (v: string) => v.split('.').map(Number) as [number, number, number];
const order = (a: string, b: string) => { const x = parts(a), y = parts(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

/** The versions before `version` that reached customers, newest first, each with the commit it was cut from.
 *  A publication record alone is not enough: while the public copy is held none is written, though the app update goes out. From 0.4.31 to 0.4.33
 *  the notes therefore told everything since 0.4.30 again. The release run says that the update went out, and `cut.sha` names the commit. */
export function customerCutsBefore(version: string, root: string): { version: string; commit: string }[] {
  const dir = join(root, 'release');
  const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
  const json = (path: string) => { try { return JSON.parse(read(path)) as Record<string, any>; } catch { return null; } };
  return (existsSync(dir) ? readdirSync(dir) : []).filter(v => VERSION.test(v) && order(v, version) < 0).sort((a, b) => order(b, a)).flatMap(v => {
    const record = json(join(dir, v, 'release.json'));
    if (record?.version === v && typeof record.publishedAt === 'string' && record.publishedAt.trim() && typeof record.sourceCommit === 'string' && record.sourceCommit)
      return [{ version: v, commit: record.sourceCommit }];
    const feed = json(join(root, 'release-graph', v, 'state.json'))?.steps?.['desktop-feed-publish'];
    const commit = read(join(dir, v, 'cut.sha')).trim();
    return feed?.status === 'done' && feed.exit === 0 && !feed.held && /^[0-9a-f]{40}$/.test(commit) ? [{ version: v, commit }] : [];
  });
}
