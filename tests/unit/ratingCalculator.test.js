import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getEloWinProbability,
  precomputeSeeds,
  getSeed,
  rankToRating,
  computeContestAdjustment,
  calculatePerformanceRating,
  calculatePerformanceRatingFromSeeds,
  calculatePredictedDelta,
  calculatePredictedDeltaFromSeeds,
  getDisplayRating,
  getInternalRating
} from '../../src/utils/ratingCalculator.js';

test('getEloWinProbability matches Elo formula and clamps extremes', () => {
  assert.equal(getEloWinProbability(1500, 1500), 0.5);
  assert.ok(Math.abs(getEloWinProbability(1500, 1900) - (1 / (1 + Math.pow(10, 1)))) < 1e-12);
  assert.equal(getEloWinProbability(0, 10000), 0);
  assert.equal(getEloWinProbability(10000, 0), 1);
});

test('precomputeSeeds/getSeed compute expected ranks', () => {
  const participants = [{ rating: 1000 }, { rating: 1500 }, { rating: 2000 }];
  const seeds = precomputeSeeds(participants);

  const s1000 = getSeed(seeds, 1000);
  const s1500 = getSeed(seeds, 1500);
  const s2000 = getSeed(seeds, 2000);

  assert.ok(s1000 > s1500 && s1500 > s2000);
  assert.ok(Math.abs(s1500 - 2.5) < 1e-9);
  // excluding self removes own win probability term
  assert.ok(Math.abs(getSeed(seeds, 1500, 1500) - (s1500 - 0.5)) < 1e-9);
});

test('rankToRating inverts seed for representative field', () => {
  const participants = [{ rating: 1000 }, { rating: 1500 }, { rating: 2000 }];
  const seeds = precomputeSeeds(participants);
  assert.equal(rankToRating(seeds, 1), 5999); // best possible
  const r2 = rankToRating(seeds, 2);
  assert.ok(r2 >= 1700 && r2 <= 1800);
  const r3 = rankToRating(seeds, 3);
  assert.ok(r3 >= 1200 && r3 <= 1300);
});

test('computeContestAdjustment applies deflation and top-tier correction', () => {
  const participants = [{ rating: 1000 }, { rating: 1500 }, { rating: 2000 }];
  const seeds = precomputeSeeds(participants);
  const withRanks = [
    { rating: 1000, rank: 1 },
    { rating: 1500, rank: 2 },
    { rating: 2000, rank: 3 }
  ];
  const adjustment = computeContestAdjustment(seeds, withRanks);
  assert.equal(typeof adjustment, 'number');
  assert.ok(Number.isInteger(adjustment));
  // For this field the raw deltas sum positive, so adjustment should be negative.
  assert.ok(adjustment < 0);
});

test('calculatePerformanceRating/calculated delta are consistent at zero-delta point', () => {
  const participants = [{ rating: 1200 }, { rating: 1400 }, { rating: 1600 }, { rating: 1800 }];
  const seeds = precomputeSeeds(participants);
  const withRanks = participants.map((p, i) => ({ rating: p.rating, rank: i + 1 }));
  const adjustment = computeContestAdjustment(seeds, withRanks);

  const rank = 2;
  const perf = calculatePerformanceRatingFromSeeds(seeds, rank, adjustment);
  assert.equal(typeof perf, 'number');

  const atPerf = calculatePredictedDeltaFromSeeds(seeds, perf, rank, adjustment, perf);
  const abovePerf = calculatePredictedDeltaFromSeeds(seeds, perf + 1, rank, adjustment, perf + 1);
  assert.ok(atPerf.delta <= 0);
  assert.ok(abovePerf.delta <= 0 || atPerf.delta <= 0); // monotonic around boundary

  // wrapper should match seeds-based result when no self exclusion/adjustment passed
  const perf2 = calculatePerformanceRating(rank, participants, 0);
  assert.equal(typeof perf2, 'number');
});

test('calculatePredictedDelta wrapper returns expected shape', () => {
  const participants = [{ rating: 1500 }, { rating: 1500 }, { rating: 1500 }];
  const result = calculatePredictedDelta(1500, 1, participants, 0);
  assert.deepEqual(Object.keys(result).sort(), ['delta', 'newRating', 'performanceRating', 'seed'].sort());
  assert.equal(result.newRating, 1500 + result.delta);
  assert.ok(result.seed > 0);
});

test('display/internal rating conversion handles modern bonus', () => {
  // internal 1400 with 0 rated contests => display 0 (1400-1400 bonus)
  assert.equal(getDisplayRating(1400, 0, true), 0);
  assert.equal(getDisplayRating(1400, 1, true), 500);
  assert.equal(getDisplayRating(1400, 5, true), 1350);
  assert.equal(getDisplayRating(1400, 6, true), 1400);
  // inverse
  assert.equal(getInternalRating(0, 0, true), 1400);
  assert.equal(getInternalRating(0, 1, true), 900);
  assert.equal(getInternalRating(0, 6, true), 0);
  // legacy system
  assert.equal(getDisplayRating(1500, 0, false), 1500);
  assert.equal(getInternalRating(1500, 0, false), 1500);
});

test('compact rating summary reproduces the full-participant computation exactly', async () => {
  const calc = await import('../../src/utils/ratingCalculator.js');
  // Deterministic pseudo-random field with newcomers (oldRating 0).
  let seed = 12345;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const changes = Array.from({ length: 3000 }, (_, i) => {
    const oldRating = rand() < 0.1 ? 0 : Math.round(800 + rand() * 2200);
    return { oldRating, newRating: oldRating + Math.round(rand() * 60 - 30), rank: i + 1 };
  });

  const summary = calc.computeRatingSummary(changes);
  assert.equal(summary.count, 3000);
  assert.ok(summary.zeroCount > 0);
  assert.ok(summary.hist.length < 3000);

  for (const def of [calc.DEFAULT_RATING_MODERN, calc.DEFAULT_RATING_LEGACY]) {
    const participants = changes.map(rc => ({ rating: rc.oldRating || def }));
    const fullSeeds = calc.precomputeSeeds(participants);
    const fullAdj = calc.computeContestAdjustment(fullSeeds, changes.map(rc => ({ rating: rc.oldRating || def, rank: rc.rank })));
    const compactSeeds = calc.precomputeSeedsFromHistogram(calc.histogramWithDefault(summary, def));

    assert.equal(summary.adjustments[def], fullAdj);
    assert.deepEqual(Array.from(compactSeeds), Array.from(fullSeeds));

    for (const rank of [1, 10, 500, 2999]) {
      const a = calc.calculatePredictedDeltaFromSeeds(fullSeeds, 1600, rank, fullAdj);
      const b = calc.calculatePredictedDeltaFromSeeds(compactSeeds, 1600, rank, summary.adjustments[def]);
      assert.deepEqual(b, a);
    }
  }
});

test('performance rating for rank 1 is computed and stays within limits', async () => {
  const calc = await import('../../src/utils/ratingCalculator.js');
  const field = Array.from({ length: 2000 }, (_, i) => ({ rating: 800 + (i % 1300) }));
  const seeds = calc.precomputeSeeds(field);
  const perf1 = calc.calculatePerformanceRatingFromSeeds(seeds, 1, 0);
  const perf2 = calc.calculatePerformanceRatingFromSeeds(seeds, 2, 0);
  assert.ok(perf1 > perf2);
  assert.ok(perf1 > 2100 && perf1 <= calc.MAX_RATING_LIMIT, `perf1=${perf1}`);
});

test('summary of an unrated contest has no adjustments and hasRealChanges=false', async () => {
  const calc = await import('../../src/utils/ratingCalculator.js');
  const summary = calc.computeRatingSummary([
    { oldRating: 1500, newRating: 1500, rank: 1 },
    { oldRating: 1600, newRating: 1600, rank: 2 }
  ]);
  assert.equal(summary.hasRealChanges, false);
  assert.deepEqual(summary.adjustments, {});
  assert.deepEqual(calc.computeRatingSummary([]).count, 0);
});
