import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export function opTickets(config: string, enabled: boolean) {
  const dir = join(config, 'review-results');
  function read(pr: number, head: string, core = false) {
    if (!enabled || !/^[a-f0-9]{40}$/.test(head)) return;
    const name = `opwaiver-${core ? 'core-' : ''}${pr}-${head.slice(0, 12)}.json`;
    try {
      const stamp = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const w = stamp.waiver, run = w?.headTestRun;
      if (Number(stamp.pr) === pr && stamp.headCommit === head && w?.by === 'OP' &&
          w.pregate === 'post-land' && run?.sha === head && run.fail === 0 && (run.exit === undefined || run.exit === 0))
        return name;
    } catch { /* missing or incomplete stamp */ }
  }
  return {
    ticket: (pr: number, head: string) => read(pr, head) ?? read(pr, head, true),
    scan(since: number) {
      if (!enabled) return [];
      let names: string[];
      try { names = readdirSync(dir); } catch { return []; }
      return names.flatMap(name => {
        const match = /^opwaiver-(core-)?(\d+)-[a-f0-9]{12}\.json$/.exec(name);
        if (!match) return [];
        try {
          const file = join(dir, name), at = statSync(file).mtimeMs;
          if (at < since) return [];
          const pr = Number(match[2]), head: string = JSON.parse(readFileSync(file, 'utf8')).headCommit;
          return read(pr, head, !!match[1]) === name ? [{ pr, head, at, receipt: name }] : [];
        } catch { return []; }
      });
    },
  };
}
