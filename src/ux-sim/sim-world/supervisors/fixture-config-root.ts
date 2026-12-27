// A fixture that changes its state stamp must also select its config root: the
// sim runner deliberately supplies an explicit --config-dir, which wins over it.
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

export function fixtureConfigRoot(root: string): () => void {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root, 'flag');
  return () => {
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, source);
  };
}
