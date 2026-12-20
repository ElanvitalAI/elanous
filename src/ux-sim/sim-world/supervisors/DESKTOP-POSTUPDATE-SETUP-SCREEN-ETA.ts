import { postUpdateScene } from '../../../../apps/desktop/src/post-update-setup.fixture.js';

export const simWorldScenarios = [{
  id: 'DESKTOP-POSTUPDATE-SETUP-SCREEN-ETA',
  title: 'Windows update completion and first install on the same PC',
  async run() {
    await postUpdateScene();
    return { ok: true };
  },
}];
