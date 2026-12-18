const { cleanup } = require('./helpers/temp-db.cjs').useTempDatabase();
const { test, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');

// sync.js binds parseFit when it loads, so stub it before requiring sync.
mock.method(require('../src/fit'), 'parseFit', async () => ({ sensors: [{ key: 'quarq:dzero:1' }] }));
const updateGear = mock.method(require('../src/strava'), 'updateActivityGear', async () => ({}));
const mappings = require('../src/store/mappings');
const sync = require('../src/sync');

after(() => { mock.restoreAll(); cleanup(); });
beforeEach(() => updateGear.mock.resetCalls());

mappings.upsert(1, { sensorKey: 'quarq:dzero:1', gearId: 'b-mapped', gearName: 'Crux' });

const activity = { id: 5, start_date: '2026-10-18T15:00:00Z', gear_id: 'b-default' };
const withFit = { test: { isConfigured: () => true, fetch: async () => ({ fitPath: 'unused.fit', cleanup() {} }) } };
const withoutFit = { test: { isConfigured: () => true, fetch: async () => null } };
const run = (athleteId, options = {}, sport_type) =>
  sync.processActivity(athleteId, { ...activity, sport_type }, { sources: ['test'], providers: withFit, ...options });

test('a matching mapping replaces gear already set on the activity', async () => {
  assert.equal((await run(1)).status, 'ok');
  assert.deepEqual(updateGear.mock.calls.map(call => call.arguments), [[1, 5, 'b-mapped']]);
});

test('existing gear is untouched when no mapping matches', async () => {
  assert.equal((await run(2)).status, 'no_mapping');
  assert.equal(updateGear.mock.callCount(), 0);
});

test('existing gear is untouched when no FIT file is found', async () => {
  assert.equal((await run(1, { providers: withoutFit })).status, 'no_fit');
  assert.equal(updateGear.mock.callCount(), 0);
});

test('a dry run reports the replacement without making it', async () => {
  const result = await run(1, { dryRun: true });
  assert.equal(result.status, 'dry_run');
  assert.equal(result.matched.gear_id, 'b-mapped');
  assert.equal(updateGear.mock.callCount(), 0);
});

test('non-cycling activities are skipped without fetching a FIT or changing gear', async () => {
  let fetched = false;
  const providers = { test: { isConfigured: () => true, fetch: async () => { fetched = true; return null; } } };
  for (const sport_type of ['Run', 'Hike', 'WeightTraining']) {
    const result = await sync.processActivity(1, { ...activity, sport_type }, { sources: ['test'], providers });
    assert.equal(result.status, 'not_cycling');
  }
  assert.equal(fetched, false);
  assert.equal(updateGear.mock.callCount(), 0);
});

test('cycling sport types are processed', async () => {
  for (const sport_type of ['Ride', 'GravelRide', 'MountainBikeRide', 'VirtualRide']) {
    assert.equal((await run(1, { dryRun: true }, sport_type)).status, 'dry_run');
  }
});

test('recent rides page back past non-cycling activities', async () => {
  const strava = require('../src/strava');
  const pages = [
    [{ id: 1, sport_type: 'Run' }, { id: 2, sport_type: 'Ride' }],
    [{ id: 3, sport_type: 'Hike' }, { id: 4, sport_type: 'GravelRide' }],
    [{ id: 5, sport_type: 'Ride' }],
  ];
  const list = mock.method(strava, 'listRecentActivities', async (athleteId, perPage, page) => pages[page - 1] || []);
  try {
    const rides = await sync.listRecentRides(1, 2, { pageSize: 2 });
    assert.deepEqual(rides.map(a => a.id), [2, 4]);
    assert.equal(list.mock.callCount(), 2);
  } finally {
    list.mock.restore();
  }
});
