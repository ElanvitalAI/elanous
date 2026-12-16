import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyGcpFailure, gcpAuthArgs, gcpAutomationAuth, gcpStopGuard, loadGcpAuthPolicy, parseGcpAuthPolicy } from './gcp-keyless-auth.js';

const POL = loadGcpAuthPolicy();
const cfg = JSON.stringify({ type: 'external_account', service_account_impersonation_url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/r@p.iam.gserviceaccount.com:generateAccessToken', credential_source: { environment_id: 'aws1' } });

test('GCP-KEYLESS: the shipped policy names the vault configs, the AWS subject and the keep-on keys', () => {
  expect(POL.wif).toEqual({ reader: 'GCP_WIF_CRED_CONFIG', actor: 'GCP_WIF_CRED_CONFIG_ACTOR' });
  expect(POL.awsEnv).toEqual(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']);
  expect(POL.keepOnLabels).toContain('elanous-keep-on');
  expect(parseGcpAuthPolicy('{}').wif.reader).toBe('GCP_WIF_CRED_CONFIG');
});

test('GCP-KEYLESS: wif mode = a 0600 override file · the AWS subject · no human session env · no impersonation flag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gcp-keyless-'));
  try {
    const a = gcpAutomationAuth('reader', { getSecret: id => (id === POL.wif.reader ? cfg : id.startsWith('AWS_') ? 'v' : undefined), baseEnv: Object.assign(Object.create(null) as NodeJS.ProcessEnv, { CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT: 'x', CLOUDSDK_CORE_ACCOUNT: 'human@x', AWS_PROFILE: 'p' }), credDir: dir });
    expect(a.mode).toBe('wif');
    if (a.mode !== 'wif') return;
    expect(a.serviceAccount).toBe('r@p.iam.gserviceaccount.com');
    expect(a.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE).toBe(a.credFile);
    expect(a.env.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT).toBeUndefined();
    expect(a.env.CLOUDSDK_CORE_ACCOUNT).toBeUndefined();
    expect(a.env.AWS_PROFILE).toBeUndefined();
    expect(a.env.AWS_ACCESS_KEY_ID).toBe('v');
    expect(statSync(a.credFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(a.credFile, 'utf8')).toBe(cfg);
    expect(gcpAuthArgs(a, 'sa@x')).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('GCP-KEYLESS: no config = legacy (old flags) · config without the AWS subject or broken = unmeasurable', () => {
  const legacy = gcpAutomationAuth('actor', { getSecret: () => undefined, baseEnv: Object.create(null) as NodeJS.ProcessEnv });
  expect(legacy.mode).toBe('legacy');
  expect(gcpAuthArgs(legacy, 'sa@x')).toEqual(['--impersonate-service-account=sa@x']);
  expect(gcpAutomationAuth('reader', { getSecret: id => (id === POL.wif.reader ? cfg : undefined), baseEnv: Object.create(null) as NodeJS.ProcessEnv }).mode).toBe('unmeasurable');
  expect(gcpAutomationAuth('reader', { getSecret: id => (id === POL.wif.reader ? '{oops' : undefined), baseEnv: Object.create(null) as NodeJS.ProcessEnv }).mode).toBe('unmeasurable');
});

test('GCP-KEYLESS: failure kinds and the keep-on guard', () => {
  expect(classifyGcpFailure('ERROR: Reauthentication failed. cannot prompt')).toBe('auth');
  expect(classifyGcpFailure("Permission 'compute.instances.list' denied")).toBe('permission');
  expect(classifyGcpFailure('boom')).toBe('other');
  expect(gcpStopGuard({ 'elanous-keep-on': 'true' }, POL).allowed).toBe(false);
  expect(gcpStopGuard({ 'keep-on': 'true' }, POL).allowed).toBe(false);
  expect(gcpStopGuard({ 'elanous-keep-on': 'false', owner: 'guardian-spot' }, POL).allowed).toBe(true);
  expect(gcpStopGuard(null, POL).allowed).toBe(true);
});
