import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAppDatabaseCopy, restoreSelectedAppDatabase } from '../../../nexus/apps/app-restore.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-DATA-PRESERVED-RESTORE',
  title: 'Restore preserves the prior database and returns the selected rows',
  async run(ctx) {
    const currentPath = join(ctx.universeRoot, 'bookings.sqlite');
    const selectedPath = join(ctx.universeRoot, 'copies', 'selected.sqlite');
    const preservedPath = join(ctx.universeRoot, 'copies', 'before-restore.sqlite');
    const blockedParent = join(ctx.universeRoot, 'blocked');
    const blockedPreservedPath = join(blockedParent, 'before-restore.sqlite');
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    };
    try {
      const initial = new Database(currentPath);
      try {
        initial.exec('CREATE TABLE bookings (id TEXT PRIMARY KEY);');
        for (const id of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']) initial.query('INSERT INTO bookings (id) VALUES (?)').run(id);
      } finally { initial.close(); }
      check('selected copy', createAppDatabaseCopy(currentPath, selectedPath), { path: selectedPath, rowsVerified: 10 });
      const changed = new Database(currentPath);
      try {
        for (const id of ['11', '12', '13', '14', '15']) changed.query('INSERT INTO bookings (id) VALUES (?)').run(id);
      } finally { changed.close(); }
      const result = restoreSelectedAppDatabase(currentPath, selectedPath, preservedPath);
      check('restore result', result, { path: currentPath, restoredPath: currentPath, preservedPath, rowsVerified: 10 });
      const restored = new Database(currentPath);
      const preserved = new Database(preservedPath);
      try {
        check('restored rows', restored.query('SELECT id FROM bookings ORDER BY id').all(), [
          { id: '1' }, { id: '10' }, { id: '2' }, { id: '3' }, { id: '4' },
          { id: '5' }, { id: '6' }, { id: '7' }, { id: '8' }, { id: '9' },
        ]);
        check('preserved rows', preserved.query('SELECT id FROM bookings ORDER BY id').all(), [
          { id: '1' }, { id: '10' }, { id: '11' }, { id: '12' }, { id: '13' },
          { id: '14' }, { id: '15' }, { id: '2' }, { id: '3' }, { id: '4' },
          { id: '5' }, { id: '6' }, { id: '7' }, { id: '8' }, { id: '9' },
        ]);
      } finally { restored.close(); preserved.close(); }
      writeFileSync(blockedParent, 'disk is full');
      let copyFailed = false;
      try { restoreSelectedAppDatabase(currentPath, selectedPath, blockedPreservedPath); }
      catch (error) { copyFailed = error instanceof Error; }
      check('copy failure is reported', copyFailed, true);
      const unchanged = new Database(currentPath);
      try {
        check('copy failure keeps current rows', unchanged.query('SELECT id FROM bookings ORDER BY id').all(), [
          { id: '1' }, { id: '10' }, { id: '2' }, { id: '3' }, { id: '4' },
          { id: '5' }, { id: '6' }, { id: '7' }, { id: '8' }, { id: '9' },
        ]);
      } finally { unchanged.close(); }
      const selected = new Database(selectedPath, { readonly: true });
      try {
        check('failed copy keeps selected copy', selected.query('SELECT id FROM bookings ORDER BY id').all(), [
          { id: '1' }, { id: '10' }, { id: '2' }, { id: '3' }, { id: '4' },
          { id: '5' }, { id: '6' }, { id: '7' }, { id: '8' }, { id: '9' },
        ]);
      } finally { selected.close(); }
      const secondPreservedPath = join(ctx.universeRoot, 'copies', 'before-second-restore.sqlite');
      restoreSelectedAppDatabase(currentPath, preservedPath, secondPreservedPath);
      const recovered = new Database(currentPath, { readonly: true });
      try {
        check('restored preserved rows', recovered.query('SELECT id FROM bookings ORDER BY id').all(), [
          { id: '1' }, { id: '10' }, { id: '11' }, { id: '12' }, { id: '13' },
          { id: '14' }, { id: '15' }, { id: '2' }, { id: '3' }, { id: '4' },
          { id: '5' }, { id: '6' }, { id: '7' }, { id: '8' }, { id: '9' },
        ]);
      } finally { recovered.close(); }
      ctx.recorder.event('preserved-restore', { restoredRows: 10, preservedRows: 15, failedCopyPreservedCurrent: true });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(`selected copy restore: ${message}`, message);
    }
  },
}];
