import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesText = fs.readFileSync('firestore.rules', 'utf8');

test('firestore.rules includes default-deny catch-all and Eight Pillars guards', () => {
  assert.match(rulesText, /rules_version\s*=\s*'2';/);
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /function isValidId\(id\)/);
  assert.match(rulesText, /function isValidScenario\(/);
  assert.match(rulesText, /function isValidSimulationRun\(/);
  assert.match(rulesText, /function isValidBenchmarkSuite\(/);
  assert.match(rulesText, /allow update: if false;/);
});

// Client-side payload validator mirroring firebase-blueprint.json & firestore.rules
function validateScenarioPayload(payload: Record<string, unknown>, uid: string, verified: boolean) {
  if (!verified) return 'PERMISSION_DENIED';
  const reqKeys = [
    'id', 'ownerId', 'name', 'description', 'basePresetId',
    'seed', 'windDirectionDeg', 'flightCount', 'delayRatePct',
    'closedRunwayId', 'createdAt', 'updatedAt',
  ];
  const keys = Object.keys(payload);
  if (!reqKeys.every((k) => keys.includes(k))) return 'PERMISSION_DENIED';
  if (!keys.every((k) => reqKeys.includes(k))) return 'PERMISSION_DENIED';
  const idRegex = /^[a-zA-Z0-9_-]+$/;
  if (typeof payload.id !== 'string' || payload.id.length > 128 || !idRegex.test(payload.id)) return 'PERMISSION_DENIED';
  if (payload.ownerId !== uid) return 'PERMISSION_DENIED';
  if (typeof payload.name !== 'string' || payload.name.length < 2 || payload.name.length > 80) return 'PERMISSION_DENIED';
  if (typeof payload.seed !== 'number' || !Number.isInteger(payload.seed) || payload.seed < 1) return 'PERMISSION_DENIED';
  return 'ALLOWED';
}

test('Dirty Dozen adversarial payloads are rejected by blueprint contract', () => {
  const base = {
    id: 'scn_valid_1',
    ownerId: 'user_A',
    name: 'Morning Bank',
    description: 'Peak wave',
    basePresetId: 'peak_bank',
    seed: 42,
    windDirectionDeg: 270,
    flightCount: 40,
    delayRatePct: 15,
    closedRunwayId: '',
    createdAt: 'SERVER_TIME',
    updatedAt: 'SERVER_TIME',
  };

  assert.equal(validateScenarioPayload(base, 'user_A', true), 'ALLOWED');
  // Unverified email
  assert.equal(validateScenarioPayload(base, 'user_A', false), 'PERMISSION_DENIED');
  // Identity spoofing
  assert.equal(validateScenarioPayload({ ...base, ownerId: 'user_B' }, 'user_A', true), 'PERMISSION_DENIED');
  // Shadow field injection
  assert.equal(validateScenarioPayload({ ...base, isApproved: true }, 'user_A', true), 'PERMISSION_DENIED');
  // ID poisoning
  assert.equal(validateScenarioPayload({ ...base, id: 'bad/id..1' }, 'user_A', true), 'PERMISSION_DENIED');
  // Resource exhaustion
  assert.equal(validateScenarioPayload({ ...base, name: 'x'.repeat(500) }, 'user_A', true), 'PERMISSION_DENIED');
  // Type poisoning
  assert.equal(validateScenarioPayload({ ...base, seed: '42' }, 'user_A', true), 'PERMISSION_DENIED');
});
