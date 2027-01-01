import { strictEqual, ok } from 'node:assert';
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import { appLinkDoor } from '../../../nexus/api/app-link.js';
import { listDesignLinks, makeDesignLink } from '../../../nexus/api/design-link.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ADDRESS-GRADE', title: 'App access changes only after its question',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'links');
    createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy()).save('example', 'Example', '<html>example</html>');
    const source = { root, linkDir: dir, host: { slugs: [], getManifest: () => null }, lifecycles: () => [], versions: () => ({ list: () => [], close: () => {} }) } as unknown as AppCardSources;
    const route = (path: string, body?: object) => handleMyApps(new Request(`http://localhost/v1/my-apps${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : undefined), source);
    const card = async () => (await (await route('/page%3Aexample')).json() as { app: { grade: { grade: string; label: string; icon: string } } }).app.grade;
    const before = await card();
    strictEqual(before.grade, 'link', `expected link grade, observed ${before.grade}`);
    ok(before.icon && before.label, `expected visible icon and word, observed ${JSON.stringify(before)}`);
    const links = [makeDesignLink({ folder: '', app: 'example' }, dir), makeDesignLink({ folder: '', app: 'example' }, dir)];
    const door = { trusted: true, dir, apps: async () => new Response('ok') };
    for (const link of links) { const r = await appLinkDoor(new Request(`http://localhost/app-link/${link.key}`), door); strictEqual(r?.status, 303, `expected open link HTTP 303, observed ${r?.status}`); }
    const target = '/page%3Aexample/grade';
    const narrowing = await route(target, { grade: 'private' });
    const narrow = await narrowing.json() as { question: string; questionId: string };
    ok(narrow.question?.includes('나만'), `expected only-me question, observed ${JSON.stringify(narrow.question)}`);
    const changed = await route(target, { grade: 'private', confirm: narrow.questionId });
    strictEqual(changed.status, 200, `expected narrowing HTTP 200, observed ${changed.status}`);
    const after = await card();
    strictEqual(after.grade, 'private', `expected private grade, observed ${after.grade}`);
    strictEqual(listDesignLinks(dir).filter(link => link.app === 'example').length, 0, `expected zero open links, observed ${listDesignLinks(dir).length}`);
    let refused = false;
    try { makeDesignLink({ folder: '', app: 'example' }, dir); } catch { refused = true; }
    strictEqual(refused, true, `expected link creation to be refused while private, observed ${refused}`);
    for (const link of links) {
      const r = await appLinkDoor(new Request(`http://localhost/app-link/${link.key}`), door);
      const text = await r?.text();
      strictEqual(r?.status, 410, `expected closed HTTP 410, observed ${r?.status}`);
      ok(text?.includes('닫혔습니다'), `expected 닫혔습니다, observed ${JSON.stringify(text)}`);
    }
    const noQuestion = await route(target, { grade: 'link', confirm: 'not-a-question' });
    strictEqual(noQuestion.status, 409, `expected no-question refusal HTTP 409, observed ${noQuestion.status}`);
    strictEqual((await card()).grade, 'private', `expected private before approval, observed ${(await card()).grade}`);
    const widening = await route(target, { grade: 'link' });
    const wide = await widening.json() as { question: string; questionId: string };
    ok(wide.question?.includes('링크를 받은 사람'), `expected question naming link recipients, observed ${JSON.stringify(wide.question)}`);
    const widened = await route(target, { grade: 'link', confirm: wide.questionId });
    strictEqual(widened.status, 200, `expected widening HTTP 200, observed ${widened.status}`);
    strictEqual((await card()).grade, 'link', `expected link after approval, observed ${(await card()).grade}`);
    for (const link of links) { const r = await appLinkDoor(new Request(`http://localhost/app-link/${link.key}`), door); strictEqual(r?.status, 410, `expected old link still closed, observed ${r?.status}`); }
    const newLink = makeDesignLink({ folder: '', app: 'example' }, dir);
    const opened = await appLinkDoor(new Request(`http://localhost/app-link/${newLink.key}`), door);
    strictEqual(opened?.status, 303, `expected new link HTTP 303, observed ${opened?.status}`);
    return { ok: true };
  },
}];
