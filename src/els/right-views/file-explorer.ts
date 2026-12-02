// ELS-RIGHT-SIDETAB — the file explorer view of the right slot. NOT a new browser: the z-axis files element's own pure parts
// (elements/files-view.ts — filesProps · hydrateFiles · renderFiles · filesKey) hosted in the side column. Here only:
//   · the root follows the selected tab (cwdChange: its folder, its host); the person can still walk anywhere from there;
//   · «: go to» — type a folder (absolute, ~/…, or relative to the shown one) and Enter;
//   · reads happen only when the view is shown and something changed (a tab switch, a key) — never on a timer. A remote tab
//     reads through the same cached ssh source as the popup (files-remote.ts), whose landed read calls `changed` (an event).
// Esc (outside the filter and the go-to line) answers 'pass': the slot gives the keys back to the tab.

import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';
import { filesKey, filesListLayout, filesProps, hydrateFiles, renderFiles, type FilesProps, type FilesRemote } from '../elements/files-view.js';
import type { RightAnswer, RightView, RightViewDeps, RightWhere } from '../right-panel.js';

const KEYS = 'Space mark · a attach to eln · Enter open · ⌫ up · : go to · . hidden · / filter · Esc back to the tab';
const MAX_GOTO = 1_024;   // not-policy: input bound of one typed path (the files element's own MAX_PATH is 4096)

/** A typed folder → an absolute path (~ = home, relative = from `from`); undefined = nothing typed. */
export function resolveGoto(text: string, from: string, home: string): string | undefined {
  const raw = text.trim();
  if (!raw) return undefined;
  const expanded = raw === '~' ? home : raw.startsWith('~/') ? join(home, raw.slice(2)) : raw;
  const full = isAbsolute(expanded) ? normalize(expanded) : normalize(join(from || home, expanded));
  return full.length > 1 ? full.replace(/\/+$/, '') : full;
}

export function createFileExplorerView(deps: RightViewDeps): RightView {
  const home = deps.home || homedir();
  let remote: (FilesRemote & { dispose?: () => void }) | undefined;
  let props: FilesProps = filesProps({ dir: home })!;
  let hydrated = false;
  let goto: string | undefined;                                  // the «: go to» line while it takes keys
  let error = '';
  let tab: RightWhere | undefined;                              // the selected tab's folder (ctrl+b . goes back to it)
  let marks = new Set<string>();                                // marked files (attach), as «path» or «host:path»
  const ref = (name: string): string => { const path = join(props.dir, name); return props.host ? `${props.host}:${path}` : path; };
  const markedHere = (): ReadonlySet<string> => new Set((props.entries ?? []).filter((one) => marks.has(ref(one.name))).map((one) => one.name));
  const source = (): FilesRemote | undefined => {
    if (!props.host || !deps.remoteFiles) return undefined;
    remote ??= deps.remoteFiles(() => { if (props.host) { props = hydrateFiles(props, remote); deps.changed(); } });
    return remote;
  };
  const load = (next: FilesProps): void => {
    if (next.host && !deps.remoteFiles) { props = { ...next, entries: [], total: 0, error: 'remote — not available' }; hydrated = true; return; }
    props = hydrateFiles(next, source());
    hydrated = true;
  };
  const go = (where: RightWhere): void => {
    const next = filesProps({ host: where.host, dir: where.dir || (where.host ? '' : home), hidden: props.hidden });
    if (!next) { props = { ...props, entries: [], total: 0, error: `cannot open ${where.dir}` }; return; }
    goto = undefined; error = '';
    load(next);
  };
  return {
    id: 'files',
    title: 'Files',
    cwdChange: (where) => { tab = where; go(where); },
    follow: () => { if (tab) go(tab); return ''; },
    render: (size, focused) => {
      if (!hydrated) load(props);
      const box = { w: size.w, h: Math.max(3, size.h - (goto !== undefined || error ? 1 : 0)) };
      const rows = renderFiles(props, box, focused, marks.size ? `📁 ${marks.size} marked ·` : '📁', KEYS, markedHere());
      if (goto !== undefined) rows.push(` \u001b[36m:\u001b[0m go to ${goto}${focused ? '\u001b[7m \u001b[27m' : ''}`);
      else if (error) rows.push(` \u001b[33m${error}\u001b[0m`);
      return rows;
    },
    key: (bytes): RightAnswer => {
      if (goto !== undefined) {
        if (bytes === '\u001b') { goto = undefined; return 'consumed'; }
        if (bytes === '\r' || bytes === '\n') {
          const target = props.host ? (goto.trim().startsWith('/') ? normalize(goto.trim()) : resolveGoto(goto, props.dir, props.dir || '/')) : resolveGoto(goto, props.dir, home);
          goto = undefined;
          if (!target) return 'consumed';
          const next = filesProps({ host: props.host, dir: target, hidden: props.hidden });
          if (!next) { error = `not a folder path: ${target}`; return 'consumed'; }
          const before = props;
          load(next);
          if (props.error && !props.host) { error = props.error; props = before; } else error = '';
          return 'consumed';
        }
        if (bytes === '\u007f' || bytes === '\b') { goto = [...goto].slice(0, -1).join(''); return 'consumed'; }
        if (bytes === '\u0015') { goto = ''; return 'consumed'; }
        if (bytes.startsWith('\u001b') || /^[\u0000-\u001f\u007f]+$/.test(bytes)) return 'consumed';
        goto = (goto + bytes.replace(/[\u0000-\u001f\u007f]/g, '')).slice(0, MAX_GOTO);
        return 'consumed';
      }
      if (bytes === ':' && !props.filtering) { goto = ''; error = ''; return 'consumed'; }
      if (bytes === '\u001b' && !props.filtering) return 'pass';
      // ELS-RIGHT-SIDETAB PR2 (대표 12-02 10:2x «선택 후 첨부 — eln 으로»): Space marks a file (and steps down); `a` hands the marked
      // files (or the one under the cursor) to the selected eln tab through the attach door — never typed as path text.
      const entry = (props.entries ?? [])[props.cursor];
      if (bytes === ' ' && !props.filtering) {
        if (entry && !entry.dir) { const key = ref(entry.name); if (marks.has(key)) marks.delete(key); else marks.add(key); }
        const step = filesKey(props, 'j');
        if (step !== 'pass' && !('open' in step)) load(step);
        return 'consumed';
      }
      if (bytes === 'a' && !props.filtering) {
        const files = marks.size ? [...marks] : entry && !entry.dir ? [ref(entry.name)] : [];
        if (!files.length) { error = 'Nothing to attach — mark files with Space'; return 'consumed'; }
        if (!deps.attach) { error = 'Attach is not available here'; return 'consumed'; }
        if (deps.attach(files, 'files')) marks = new Set();
        error = '';
        return 'consumed';
      }
      const next = filesKey(props, bytes);
      if (next === 'pass') return 'pass';
      if ('open' in next) return { open: next.open };
      error = '';
      load(next);
      return 'consumed';
    },
    mouse: (at, wheel, size) => {
      if (wheel) {
        let next: FilesProps = props;
        for (let n = 0; n < 3; n++) { const step = filesKey(next, wheel > 0 ? 'j' : 'k'); if (step !== 'pass' && !('open' in step)) next = { ...next, ...step }; }
        load(next);
        return 'consumed';
      }
      const layout = filesListLayout(props, { w: size.w, h: Math.max(3, size.h - (goto !== undefined || error ? 1 : 0)) });
      const entries = props.entries ?? [];
      const index = layout.start + (at.row - layout.firstRow);
      if (at.row < layout.firstRow || at.row >= layout.firstRow + layout.bodyH || at.col < 1 || at.col > layout.listW || index >= entries.length) return 'consumed';
      if (index === props.cursor && entries[index]?.dir) { const next = filesKey(props, '\r'); if (next !== 'pass' && !('open' in next)) load(next); return 'consumed'; }
      load({ ...props, cursor: index, scroll: 0 });
      return 'consumed';
    },
    dispose: () => { remote?.dispose?.(); remote = undefined; },
  };
}
