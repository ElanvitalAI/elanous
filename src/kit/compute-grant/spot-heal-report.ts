import type { Database } from 'bun:sqlite';
const recipes = { disk: 'own-completed-scratch', runtime: 'bundled-runtime-reinstall', lease: 'relay-heartbeat-renewal' };
function table(db: Database) {
  db.run('CREATE TABLE IF NOT EXISTS spot_heal (instance TEXT, gap TEXT, detected TEXT, recipe TEXT, result TEXT, PRIMARY KEY(instance,gap))');
}
export function reportSpotHeal(db: Database, instance: string, input: unknown) {
  table(db);
  if (!Array.isArray(input) || input.length > 3) return;
  for (const row of input) {
    if (!row || !Object.hasOwn(recipes, row.gap) || row.recipe !== recipes[row.gap as keyof typeof recipes]
      || !['GREEN', 'RED', 'retire'].includes(row.result) || typeof row.detected !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.detected)) continue;
    db.run('INSERT OR REPLACE INTO spot_heal VALUES(?,?,?,?,?)', [instance, row.gap, row.detected, row.recipe, row.result]);
  }
}
export function readSpotHeal(db: Database, instance: string) {
  table(db);
  return db.query('SELECT gap,detected,recipe,result FROM spot_heal WHERE instance=? ORDER BY gap').all(instance);
}
