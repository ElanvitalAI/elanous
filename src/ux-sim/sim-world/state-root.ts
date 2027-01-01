// A scene names its own house with ELANOUS_STATE_DIR. A config root set with `--config-dir` wins over that variable for state too, so with
// the run's config root set (#57535) every such scene read and wrote the run's shared folder and not its own.
import { getElanousConfigDirOverride, resetElanousConfigDir } from '../../elanous-config-dir.js';

/** The run's config root becomes the start value of ELANOUS_STATE_DIR (when the run named none) and stops winning over it. Config follows state. */
export function followSceneStateRoot(): void {
  const config = getElanousConfigDirOverride();
  if (config === undefined) return;
  if (!process.env.ELANOUS_STATE_DIR?.trim()) process.env.ELANOUS_STATE_DIR = config;
  resetElanousConfigDir();
}
