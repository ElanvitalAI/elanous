import { strict as assert } from 'node:assert';
import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as chatSurvivalScenarios } from './CHAT-LIST-SURVIVES-A-POWER-CUT.js';

// Each child intercepts the filesystem boundary while calling the real settings writers.
const child = `
import { mock } from 'bun:test';
import * as fs from 'node:fs';
const real = { ...fs }, target = process.argv.at(-1), events = [], files = new Map();
mock.module('node:fs', () => {
  const patched = { ...real,
    openSync: (path, ...args) => { const fd = real.openSync(path, ...args); files.set(fd, String(path)); return fd; },
    fsyncSync: fd => { if (files.get(fd)?.includes(target) && files.get(fd)?.includes('.tmp')) { events.push('sync'); if (process.env.CUT === 'before') throw new Error('cut before rename'); } return real.fsyncSync(fd); },
    renameSync: (a, b) => { if (String(b) === target) { events.push('rename'); real.renameSync(a, b); if (process.env.CUT === 'after') throw new Error('cut after rename'); return; } return real.renameSync(a, b); },
  };
  return { ...patched, default: patched };
});
try {
  if (process.env.WRITER === 'link') {
    const { AcpSessionStore } = await import('./src/acp/session-store.ts');
    new AcpSessionStore(target).set('chat', 'codex-app-server', 'new');
  } else if (process.env.WRITER === 'chat') {
    const { replaceChat } = await import('./src/session/chat-list-file.ts');
    replaceChat(target, 'new complete');
  } else if (process.env.WRITER === 'restore') {
    const { restoreUserConfig } = await import('./src/user-config.ts');
    restoreUserConfig(target);
  } else if (process.env.WRITER === 'patch') {
    const { setElanousConfigDir } = await import('./src/elanous-config-dir.ts');
    setElanousConfigDir((await import('node:path')).dirname(target));
    const { patchUserConfig } = await import('./src/nexus/config/user-config.ts');
    patchUserConfig(config => { config.marker = 'new'; });
  } else {
    const { buildUserConfig, saveUserConfig } = await import('./src/user-config.ts');
    const config = buildUserConfig(target);
    config.raw = { ...config.raw, marker: 'new' };
    saveUserConfig(config, target);
  }
} catch (error) { if (!String(error).includes('cut ')) throw error; }
console.log(JSON.stringify(events));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SETTINGS-SURVIVE-A-POWER-CUT-REST-OPEN',
  title: 'Settings survive an interrupted save',
  async run(ctx) {
    const previous = await chatSurvivalScenarios[0]!.run(ctx);
    assert.equal(previous.ok, true);
    for (const writer of ['save', 'patch', 'restore', 'chat', 'link']) for (const cut of ['before', 'after', 'none']) {
      const dir = join(ctx.universeRoot, `${writer}-${cut}`);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, 'config.json');
      writeFileSync(path, writer === 'chat' ? 'old complete' : writer === 'link' ? '[{"chatId":"chat","backendId":"codex-app-server","sessionId":"old","updatedAt":"2026-01-01T00:00:00.000Z"}]' : '{"marker":"old"}\n');
      if (writer === 'restore') writeFileSync(`${path}.bak`, '{"marker":"new"}\n');
      const linked = join(dir, 'linked-session');
      if (writer === 'chat') linkSync(path, linked);
      const result = Bun.spawnSync([process.execPath, '-e', child, path], {
        env: { ...process.env, WRITER: writer, CUT: cut },
      });
      assert.equal(result.exitCode, 0, result.stderr.toString());
      assert.deepEqual(JSON.parse(result.stdout.toString().trim()), cut === 'before' ? ['sync'] : ['sync', 'rename']);
      if (writer === 'chat') {
        assert.equal(readFileSync(path, 'utf8'), cut === 'before' ? 'old complete' : 'new complete');
        assert.equal(readFileSync(linked, 'utf8'), 'old complete');
      } else if (writer === 'link') {
        assert.equal(JSON.parse(readFileSync(path, 'utf8'))[0].sessionId, cut === 'before' ? 'old' : 'new');
      } else {
        assert.equal(JSON.parse(readFileSync(path, 'utf8')).marker, cut === 'before' ? 'old' : 'new');
      }
      ctx.recorder.event('project.check', { writer, cut });
    }
    return { ok: true };
  },
}];
