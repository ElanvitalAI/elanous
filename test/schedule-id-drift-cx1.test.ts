import { test, expect } from 'bun:test';
import { openSchedulesDb, inventoryCrontab, cronEntryId, reindexCrontabEntry } from '../src/domains/schedule-registry.js';

test('crontab inventory never overwrites an unrelated source with a colliding id', () => {
  const db = openSchedulesDb(':memory:');
  try {
    const cron = '0 9 * * *';
    const command = '/usr/bin/example';
    const id = cronEntryId(cron, command);
    inventoryCrontab(db, { crontab: `${cron} ${command}\n` });
    db.run("UPDATE schedule_registry SET source='daemon', name='protected', enabled=0 WHERE id=?", [id]);
    inventoryCrontab(db, { crontab: `${cron} ${command}\n` });
    expect(db.prepare('SELECT source, name, enabled FROM schedule_registry WHERE id=?').get(id)).toEqual({ source: 'daemon', name: 'protected', enabled: 0 });
  } finally { db.close(); }
});

test('disabled line retains original id and updates actual state', () => {
  const db = openSchedulesDb(':memory:');
  try {
    const line = '0 9 * * * /usr/bin/example';
    inventoryCrontab(db, { crontab: `${line}\n` });
    const before = db.prepare('SELECT id FROM schedule_registry').get() as { id: string };
    inventoryCrontab(db, { crontab: `# ${line}\n` });
    expect(db.prepare('SELECT id, enabled FROM schedule_registry').get()).toEqual({ id: before.id, enabled: 0 });
    inventoryCrontab(db, { crontab: `${line}\n` });
    expect(db.prepare('SELECT id, enabled FROM schedule_registry').get()).toEqual({ id: before.id, enabled: 1 });
  } finally { db.close(); }
});


test('reindex does not transfer metadata to a colliding non-crontab row', () => {
  const db = openSchedulesDb(':memory:');
  try {
    const oldId = cronEntryId('0 9 * * *', '/usr/bin/example');
    const newId = cronEntryId('0 10 * * *', '/usr/bin/example');
    inventoryCrontab(db, { crontab: '0 9 * * * /usr/bin/example\n0 10 * * * /usr/bin/example\n' });
    db.run("UPDATE schedule_registry SET source='daemon', note='protected' WHERE id=?", [newId]);
    expect(reindexCrontabEntry(db, oldId, newId)).toBe(false);
    expect(db.prepare('SELECT source, note FROM schedule_registry WHERE id=?').get(newId)).toEqual({ source: 'daemon', note: 'protected' });
    expect(db.prepare('SELECT id FROM schedule_registry WHERE id=?').get(oldId)).toEqual({ id: oldId });
  } finally { db.close(); }
});
