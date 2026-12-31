import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isCombinedDiv1Div2Contest,
  getContestType,
  getContestTypeLabel,
  getContestUrl,
  getContestPageUrl,
  getProblemUrl,
  getVirtualContestKey,
  getVirtualStandingsUrl
} from '../../src/utils/contest.js';
import { formatDate, formatDateTime, formatDuration, timeAgo } from '../../src/utils/dates.js';
import {
  getRatingColorClass,
  getUserRankClass,
  getRatingTitle,
  formatDelta,
  getDeltaClass
} from '../../src/utils/rating.js';

test('contest utils classify contest types and URLs', () => {
  assert.equal(isCombinedDiv1Div2Contest('Codeforces Round #900 (Div. 1 + Div. 2)'), true);
  assert.equal(isCombinedDiv1Div2Contest('Codeforces Round #900 (Div. 2)'), false);

  assert.equal(getContestType('Educational Codeforces Round 1', 100), 'educational');
  assert.equal(getContestType('Codeforces Global Round 1', 100), 'global');
  assert.equal(getContestType('Codeforces Round (Div. 4)', 100), 'div4');
  assert.equal(getContestType('Codeforces Round (Div. 3)', 100), 'div3');
  assert.equal(getContestType('Codeforces Round (Div. 1)', 100), 'div1');
  assert.equal(getContestType('Codeforces Round (Div. 2)', 100), 'div2');
  assert.equal(getContestType('Codeforces Round 900 (Div. 1 + Div. 2)', 100), 'combined');
  assert.equal(getContestTypeLabel('combined'), 'Div. 1 + Div. 2');
  assert.equal(getContestType('Some Gym Contest', 100), 'gym');
  assert.equal(getContestType('Random Name', 100001), 'gym');
  assert.equal(getContestType('Random Name', 100), 'other');

  assert.equal(getContestTypeLabel('div2'), 'Div. 2');
  assert.equal(getContestTypeLabel('unknown'), 'Other');

  assert.equal(getContestUrl(123), 'https://codeforces.com/contest/123');
  assert.equal(getContestPageUrl(123, 'my'), 'https://codeforces.com/contest/123/my');
  assert.equal(getContestPageUrl(100001, 'standings/friends/true'), 'https://codeforces.com/gym/100001/standings/friends/true');
  assert.equal(getContestPageUrl(100001), 'https://codeforces.com/gym/100001');
  assert.equal(getContestUrl(100001), 'https://codeforces.com/gym/100001');
  assert.equal(getProblemUrl(123, 'A'), 'https://codeforces.com/contest/123/problem/A');
  assert.equal(getProblemUrl(100001, 'B'), 'https://codeforces.com/gym/100001/problem/B');
  assert.equal(getVirtualContestKey(123, 456), '123_456');
  assert.equal(getVirtualStandingsUrl(100001), 'https://codeforces.com/gym/100001/standings');
});

test('date utils format values and guard invalid input', () => {
  // 2024-01-02 03:04:00 UTC-ish? Use local-independent checks by constructing expected from Date.
  const ts = Math.floor(new Date(2024, 0, 2, 3, 4, 5).getTime() / 1000);
  assert.equal(formatDate(ts), '2 Jan 2024');
  assert.equal(formatDateTime(ts), '2 Jan 2024, 03:04');
  assert.equal(formatDate(null), '-');
  assert.equal(formatDateTime(0), '-');

  assert.equal(formatDuration(0), '-');
  assert.equal(formatDuration(59), '0m');
  assert.equal(formatDuration(3600 + 5 * 60), '1h 05m');
  assert.equal(formatDuration(7200), '2h 00m');

  const now = Math.floor(Date.now() / 1000);
  assert.equal(timeAgo(now - 30), 'just now');
  assert.equal(timeAgo(now - 120), '2 minutes ago');
  assert.equal(timeAgo(now - 7200), '2 hours ago');
});

test('rating utils map colors/titles/delta classes', () => {
  assert.equal(getRatingColorClass(null), 'rating-unrated');
  assert.equal(getRatingColorClass(0), 'rating-gray');
  assert.equal(getRatingColorClass(1199), 'rating-gray');
  assert.equal(getRatingColorClass(1200), 'rating-green');
  assert.equal(getRatingColorClass(1399), 'rating-green');
  assert.equal(getRatingColorClass(1400), 'rating-cyan');
  assert.equal(getRatingColorClass(1600), 'rating-blue');
  assert.equal(getRatingColorClass(1900), 'rating-violet');
  assert.equal(getRatingColorClass(2100), 'rating-orange');
  assert.equal(getRatingColorClass(2400), 'rating-red');
  assert.equal(getRatingColorClass(3000), 'rating-legendary');

  assert.equal(getUserRankClass(undefined), 'user-gray');
  assert.equal(getUserRankClass(2100), 'user-orange');

  assert.equal(getRatingTitle(null), 'unrated');
  assert.equal(getRatingTitle(1199), 'newbie');
  assert.equal(getRatingTitle(1200), 'pupil');
  assert.equal(getRatingTitle(1400), 'specialist');
  assert.equal(getRatingTitle(1600), 'expert');
  assert.equal(getRatingTitle(1900), 'candidate master');
  assert.equal(getRatingTitle(2100), 'master');
  assert.equal(getRatingTitle(2300), 'international master');
  assert.equal(getRatingTitle(2400), 'grandmaster');
  assert.equal(getRatingTitle(2600), 'international grandmaster');
  assert.equal(getRatingTitle(3000), 'legendary grandmaster');

  assert.equal(formatDelta(0), '0');
  assert.equal(formatDelta(5), '+5');
  assert.equal(formatDelta(-5), '−5');
  assert.equal(getDeltaClass(1), 'delta-positive');
  assert.equal(getDeltaClass(-1), 'delta-negative');
  assert.equal(getDeltaClass(0), 'delta-zero');
});
