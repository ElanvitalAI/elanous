import { heldFirstInstall } from './win-arm-python-walk.js';
try {
  await heldFirstInstall();
  console.log('WIN-ARM-WAIT-MUTATION: unexpectedly green');
} catch (error) {
  console.error('WIN-ARM-WAIT-MUTATION: red', String(error));
  process.exitCode = 1;
}
