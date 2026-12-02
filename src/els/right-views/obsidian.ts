// ELS-RIGHT-SIDETAB PR2 (대표 12-02 10:2x «옵시디언(메모폴더) · 고정 볼트 · 읽기 보기 + 목록 · 편집은 다음») — the Obsidian view of the
// right slot. NOT a new viewer: the z-axis Obsidian element's own pure parts (elements/obsidian-view.ts — obsidianProps ·
// hydrateObsidian · renderObsidian · obsidianKey) in the side column. The vault is FIXED (config `obsidian.vault`): the view
// has no cwdChange — switching tabs never moves it. Read-only here: `e` (edit) and `n` (new note) say where to do that
// (the popup, ctrl+b o). `a` attaches the note to the selected eln tab (the slot's attach door, source 'obsidian').

import { hydrateObsidian, obsidianKey, obsidianProps, renderObsidian, type ObsidianProps } from '../elements/obsidian-view.js';
import type { RightAnswer, RightView, RightViewDeps } from '../right-panel.js';

const EDIT_ELSEWHERE = 'Editing is in the Obsidian popup (ctrl+b o)';

export function createObsidianView(deps: RightViewDeps): RightView {
  let props: ObsidianProps = obsidianProps({})!;
  let hydrated = false;
  let note = '';
  const load = (next: ObsidianProps): void => {
    props = hydrateObsidian(next, deps.vault?.(), undefined, (rel) => { deps.attach?.([rel], 'obsidian'); });
    hydrated = true;
  };
  return {
    id: 'obsidian',
    title: 'Obsidian',
    render: (size, focused) => {
      if (!hydrated) load(props);
      const rows = renderObsidian(note ? { ...props, notice: note } : props, size, focused);
      return rows;
    },
    key: (bytes): RightAnswer => {
      if (bytes === '\u001b' && props.search === undefined) return 'pass';
      if ((bytes === 'e' || bytes === 'n') && props.search === undefined) { note = EDIT_ELSEWHERE; return 'consumed'; }
      note = '';
      const next = obsidianKey(props, bytes);
      if (next === 'pass') return 'pass';
      if (next === 'consumed') return 'consumed';
      load(next);
      return 'consumed';
    },
    mouse: (_at, wheel) => {
      if (!wheel) return 'consumed';
      let next: ObsidianProps = props;
      for (let n = 0; n < 3; n++) { const step = obsidianKey(next, wheel > 0 ? 'j' : 'k'); if (typeof step === 'object') next = { ...next, ...step }; }
      load(next);
      return 'consumed';
    },
    focus: () => { load(props); },                           // a note edited elsewhere is read again when the view takes the keys
  };
}
