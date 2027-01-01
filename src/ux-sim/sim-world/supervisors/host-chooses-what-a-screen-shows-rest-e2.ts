// The existing screen-place scene drives connected devices through the real door.
// Its E2 assertion checks an unspecialized device sees both kinds of work;
// its C1/U1 assertions pin the saved drawing and words selections.
import { simWorldScenarios as screenPlaceScenarios } from './host-chooses-what-a-screen-shows.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...screenPlaceScenarios[0]!,
  id: 'HOST-CHOOSES-WHAT-A-SCREEN-SHOWS-REST-E2',
  title: 'A legacy screen shows everything',
}];
