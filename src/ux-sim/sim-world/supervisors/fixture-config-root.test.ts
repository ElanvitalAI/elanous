import { expect, test } from 'bun:test';
import { getElanousConfigDir, getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { fixtureConfigRoot } from './fixture-config-root.js';

test('fixture config roots nest and restore the explicit runner root and its source', () => {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  try {
    setElanousConfigDir('/runner-config', 'flag');
    const restore = fixtureConfigRoot('/fixture');
    expect(getElanousConfigDir()).toBe('/fixture');
    const inner = fixtureConfigRoot('/other-fixture');
    expect(getElanousConfigDir()).toBe('/other-fixture');
    inner();
    expect(getElanousConfigDir()).toBe('/fixture');
    restore();
    expect(getElanousConfigDir()).toBe('/runner-config');
    expect(getElanousConfigDirOverrideSource()).toBe('flag');
    resetElanousConfigDir();
    fixtureConfigRoot('/fixture')();
    expect(getElanousConfigDirOverride()).toBeUndefined();
  } finally {
    if (previous === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previous, source);
  }
});
