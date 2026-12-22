// VAULT-BACKUP-RECOVER-RETRY — a key recovery that failed once must work on the next try.
// Review of #49707: a name conflict left the recovered identity behind, so the same key was refused for good; and an empty first
// backup left an unused identity that hid the backup made on the person's other computer.
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMemberCloudBackupRoute } from '../../../nexus/members/member-cloud-backup-route.js';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pushSecretBackup, recoveryText, restoreSecretBackup, statusSecretBackup,
  type SecretBackupDeps, type SecretBackupOptions } from '../../../cli/secret-backup-service.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VAULT-BACKUP-RECOVER-RETRY',
  title: 'A vault recovery that failed once works on the next try, and an empty backup hides nothing',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'vault-'));
    const db = join(root, 'members.sqlite');
    const store = createMemberStore({ path: db });
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const member = store.register({ sub: id, email: id + '@example.test', emailVerified: true, name: id },
      { consents: { privacy: 'v1', terms: 'v1' } }, now);
    store.provisionPlan({ plan: 'perks', entitlements: { 'backup.sync': true, 'backup.dataKinds': ['secrets'],
      'backup.maxSyncBytes': 268435456, 'backup.maxGenerations': 64 } }); // same fixture as secret-backup-cli.test
    store.assignPlan(member.id, 'perks');
    const token = store.createSession(member.id, now).token, secret = crypto.randomUUID();
    store.close();
    const memberStore = createMemberStore({ path: db });
    const route = createMemberCloudBackupRoute({ memberStore, dbPath: join(root, 'backups.sqlite'), now: () => new Date(now) });
    let home = root, vault: Record<string, string> = {};
    const answers = new Map<string, Response>();
    let rolledBack: Map<string, Response> | undefined; // the account serves these earlier answers again
    const deps: SecretBackupDeps = {
      fetch: (async (url, init) => {
        const request = new Request(url as string, init);
        const spot = `${request.method} ${url}`;
        if (rolledBack?.has(spot)) return rolledBack.get(spot)!.clone();
        const response = (await route.handle(request))!;
        if (request.method === 'GET') answers.set(spot, response.clone());
        return response;
      }) as typeof fetch,
      listSecrets: async () => Object.keys(vault), getSecret: async name => vault[name],
      importSecrets: async (entries, overwrite) => {
        const conflicts = Object.keys(entries).filter(name => name in vault);
        const imported = overwrite || !conflicts.length;
        if (imported) Object.assign(vault, entries);
        return { imported, conflicts, changedSinceConfirmation: false };
      },
    };
    type Answer = { code?: string; remote?: string; count?: number };
    const ask = async (run: (options: SecretBackupOptions) => Promise<object>): Promise<Answer> => {
      try { return await run({ baseUrl: 'https://api.example.test', sessionFile: join(home, 'session'), identityFile: identityFile(), machineIdentity: true }); }
      catch (error) { return { code: (error as Error).message }; }
    };
    const push = () => ask(o => pushSecretBackup(o, deps));
    const status = () => ask(o => statusSecretBackup(o, deps));
    const identityFile = () => join(home, 'identity.json');
    const identity = () => JSON.parse(readFileSync(identityFile(), 'utf8'));
    const machine = (left?: object) => {
      home = mkdtempSync(join(root, 'machine-'));
      vault = {};
      writeFileSync(join(home, 'session'), token, { mode: 0o600 });
      if (left) writeFileSync(identityFile(), JSON.stringify(left), { mode: 0o600 });
    };
    const seed = (value: string) => { vault.OPENAI_API_KEY = value; };
    const wrong = (what: string, answer: unknown) => simWorldFailure(JSON.stringify(answer), what);
    try {
      machine();
      seed(secret);
      if ((await push()).code) return wrong('first backup', '');
      const first = identity();
      const key = recoveryText(identityFile());
      const recover = (overwrite = false) => ask(o => restoreSecretBackup({ ...o, recoveryKey: key, overwrite }, deps));

      // 1. A key with the same name stops the import; once the person decides, the same recovery key still works.
      machine();
      seed(crypto.randomUUID());
      let answer = await recover();
      if (answer.code !== 'BACKUP_IMPORT_CONFLICT') return wrong('a name conflict is not reported', answer);
      answer = await status();
      if (existsSync(identityFile()) || answer.remote !== 'unknown') return wrong('a failed recovery left its identity behind', answer);
      answer = await recover(true);
      if (answer.count !== 1 || (await status()).remote !== 'present') return wrong('the second try is refused', answer);
      ctx.recorder.event('vault.recover', { retry: 'works' });

      // 2. An empty backup creates nothing, so the backup from the other computer is still offered.
      machine();
      answer = await push();
      if (answer.code !== 'BACKUP_EMPTY' || existsSync(identityFile())) return wrong('an empty backup left an identity', answer);
      answer = await recover();
      if (answer.count !== 1) return wrong('recovery after an empty backup', answer);

      // Edge: that unused identity already exists on this computer (left by an older version).
      machine({ ...first, id: crypto.randomUUID(), generation: 0 });
      answer = await status();
      if (answer.remote !== 'unknown') return wrong('an unused identity hides the backup', answer);
      answer = await recover();
      if (answer.count !== 1) return wrong('recovery over an unused identity', answer);

      // Edge: the computer stopped between saving the identity and importing the keys.
      machine({ ...first, restoreRequired: true });
      answer = await recover();
      if (answer.count !== 1) return wrong('an interrupted recovery cannot be repeated', answer);

      // Edge: same id and public keys, another sender secret. Not the same key: what is on disk stays.
      const mixed = { ...first, restoreRequired: true, senderSecretKey: Buffer.alloc(64, 7).toString('base64') };
      machine(mixed);
      answer = await recover();
      if (answer.code !== 'BACKUP_IDENTITY_CHANGED' || identity().senderSecretKey !== mixed.senderSecretKey) return wrong('a different key resumed the recovery', answer);

      // Edge: the first try saw a newer backup, then the account went back to the older one.
      machine();
      await recover(true); // only to record the generation 1 answers
      const older = new Map(answers);
      machine({ ...first });
      seed(secret);
      if ((await push()).code) return wrong('second generation', '');
      machine();
      seed(crypto.randomUUID());
      answer = await recover();
      if (answer.code !== 'BACKUP_IMPORT_CONFLICT') return wrong('conflict on the second generation', answer);
      rolledBack = older;
      answer = await recover(true);
      if (!answer.code || answer.code === 'BACKUP_IMPORT_CONFLICT') return wrong('an older backup was taken after a newer one was seen', answer);
      rolledBack = undefined;
      answer = await recover(true);
      if (answer.count !== 1) return wrong('the newer backup is refused', answer);

      // Edge: this computer has a real backup of its own. Another recovery key never replaces it.
      machine();
      seed(crypto.randomUUID());
      if ((await push()).code) return wrong('own backup', '');
      const own = identity();
      const lost = { ...own, generation: 0 }; // the upload arrived but its answer was lost
      for (const left of [own, lost]) {
        writeFileSync(identityFile(), JSON.stringify(left), { mode: 0o600 });
        answer = await recover(true);
        if (answer.code !== 'BACKUP_IDENTITY_CHANGED' || identity().id !== own.id) return wrong('a used identity was replaced', answer);
      }
      ctx.recorder.event('vault.identity', { own: 'kept' });
      return { ok: true };
    } finally { route.close(); memberStore.close(); rmSync(root, { recursive: true, force: true }); }
  },
}];
