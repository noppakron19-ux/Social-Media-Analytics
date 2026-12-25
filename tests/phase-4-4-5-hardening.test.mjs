import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beginLatestRequest,
  getCachedValue,
  invalidateLatestRequest,
  isLatestRequest,
} from '../src/services/requestControl.ts';
import { addDaysToDateOnly, getWeeklyDateWindow } from '../src/services/dateOnly.ts';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('cache hit invalidates an in-flight response for a different query', async () => {
  const sequence = { current: 0 };
  const controllerRef = { current: null };
  const cache = new Map([['A', { query: 'A' }]]);
  let visible = null;

  const requestAId = beginLatestRequest(sequence, controllerRef);
  const requestAController = new AbortController();
  controllerRef.current = requestAController;
  const requestA = deferred();

  const requestBId = beginLatestRequest(sequence, controllerRef);
  assert.equal(requestAController.signal.aborted, true);
  const requestBController = new AbortController();
  controllerRef.current = requestBController;
  const requestB = deferred();

  const cachedRequestId = beginLatestRequest(sequence, controllerRef);
  assert.equal(requestBController.signal.aborted, true);
  visible = getCachedValue(cache, 'A', false);
  assert.deepEqual(visible, { query: 'A' });
  assert.equal(isLatestRequest(sequence, cachedRequestId), true);

  requestB.resolve({ query: 'B' });
  const staleB = await requestB.promise;
  if (isLatestRequest(sequence, requestBId)) visible = staleB;
  assert.deepEqual(visible, { query: 'A' });

  requestA.resolve({ query: 'A-network' });
  const staleA = await requestA.promise;
  if (isLatestRequest(sequence, requestAId)) visible = staleA;
  assert.deepEqual(visible, { query: 'A' });
});

test('retry bypasses cache but starts a fresh request generation', () => {
  const sequence = { current: 0 };
  const controllerRef = { current: null };
  const cache = new Map([['key', 'cached']]);
  assert.equal(getCachedValue(cache, 'key', true), undefined);
  const requestId = beginLatestRequest(sequence, controllerRef);
  assert.equal(requestId, 1);
  assert.equal(isLatestRequest(sequence, requestId), true);
});

test('leaving a view aborts and invalidates its active requests', () => {
  for (const name of ['posts', 'categories']) {
    const sequence = { current: 4 };
    const controller = new AbortController();
    const controllerRef = { current: controller };
    const invalidatedId = invalidateLatestRequest(sequence, controllerRef);
    assert.equal(controller.signal.aborted, true, `${name} signal should abort`);
    assert.equal(controllerRef.current, null);
    assert.equal(invalidatedId, 5);
    assert.equal(isLatestRequest(sequence, 4), false);
  }
});

test('weekly range covers seven date-only days ending on the selected date', () => {
  assert.deepEqual(getWeeklyDateWindow('2026-12-18'), {
    startDate: '2026-12-12',
    endDate: '2026-12-18',
  });
});

test('date-only arithmetic crosses month and year boundaries', () => {
  assert.equal(addDaysToDateOnly('2026-03-03', -6), '2026-02-25');
  assert.deepEqual(getWeeklyDateWindow('2026-01-03'), {
    startDate: '2025-12-28',
    endDate: '2026-01-03',
  });
});

test('date-only range does not vary with the process timezone', () => {
  const originalTimezone = process.env.TZ;
  try {
    process.env.TZ = 'Asia/Bangkok';
    const bangkok = getWeeklyDateWindow('2026-12-18');
    process.env.TZ = 'UTC';
    const utc = getWeeklyDateWindow('2026-12-18');
    assert.deepEqual(bangkok, utc);
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});
