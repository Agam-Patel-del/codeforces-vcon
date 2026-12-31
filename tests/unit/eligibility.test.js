import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { deriveRatedRange, isRatingInRange, formatRatedRange } from '../../src/utils/eligibility.js';

// Real contest.ratingChanges distributions (old ratings bucketed by 100).
const FIXTURES = JSON.parse(readFileSync(new URL('../fixtures/ratedRanges.json', import.meta.url), 'utf8'));

function rangeOf(id) {
  return deriveRatedRange(FIXTURES[id]);
}

test('derives the rated range of a three-way split round from its results', () => {
  assert.deepEqual(rangeOf(2302), { min: 2100, max: null }); // Div. 1
  assert.deepEqual(rangeOf(2303), { min: 1600, max: 2100 }); // Div. 2: 1600-2099
  assert.deepEqual(rangeOf(2304), { min: null, max: 1600 }); // Div. 3
  assert.deepEqual(rangeOf(1888), { min: 1500, max: 2100 }); // 2023 three-way Div. 2
});

test('derives classic division limits from results', () => {
  assert.deepEqual(rangeOf(2288), { min: null, max: 1900 }); // Div. 2 with parallel Div. 1
  assert.deepEqual(rangeOf(2300), { min: null, max: 2100 }); // standalone Div. 2
  assert.deepEqual(rangeOf(2293), { min: null, max: 2100 }); // Educational
  assert.deepEqual(rangeOf(2290), { min: null, max: 1400 }); // Div. 4
  assert.deepEqual(rangeOf(734), { min: null, max: 1900 }); // legacy Div. 2 (no newcomers at 0)
});

test('rounds open to everyone have no limits', () => {
  assert.deepEqual(rangeOf(2301), { min: null, max: null });
});

test('too few rated participants returns null so the caller falls back', () => {
  assert.equal(deriveRatedRange({ hist: [[1500, 100], [1700, 50]], zeroCount: 0 }), null);
  assert.equal(deriveRatedRange(null), null);
  assert.equal(deriveRatedRange({ count: 0 }), null);
});

test('isRatingInRange and formatRatedRange', () => {
  const div2 = { min: 1600, max: 2100 };
  assert.equal(isRatingInRange(1599, div2), false);
  assert.equal(isRatingInRange(1600, div2), true);
  assert.equal(isRatingInRange(2099, div2), true);
  assert.equal(isRatingInRange(2100, div2), false);
  assert.equal(isRatingInRange(0, { min: null, max: 1600 }), true);
  assert.equal(isRatingInRange(0, { min: 2100, max: null }), false);

  assert.equal(formatRatedRange(div2), '1600–2099');
  assert.equal(formatRatedRange({ min: null, max: 1600 }), '< 1600');
  assert.equal(formatRatedRange({ min: 2100, max: null }), '>= 2100');
  assert.equal(formatRatedRange({ min: null, max: null }), 'all ratings');
});
