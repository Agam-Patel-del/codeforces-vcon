import React, { useState, useEffect, useMemo, useSyncExternalStore } from 'react';
import CodeforcesHeader from '../components/CodeforcesHeader.jsx';
import * as contestStore from '../services/contestStore.js';
import { isPendingEnrichment } from '../services/virtualContestService.js';
import { formatDateTime, formatDuration } from '../utils/dates.js';
import { getRatingColorClass, formatDelta, getDeltaClass } from '../utils/rating.js';
import { getContestUrl, getContestPageUrl, getProblemUrl, getVirtualStandingsUrl } from '../utils/contest.js';
import { formatRatedRange } from '../utils/eligibility.js';

import { getPerformanceRating } from '../services/ratingService.js';

/** "Yes (1600–2099)", "No (unrated contest)", ... or null when not applicable. */
function describeRatedStatus(contest) {
  if (contest.isTeam || contest.contestType === 'gym' || contest.contestId >= 100000) return null;
  const range = contest.eligibilitySource === 'results' && contest.ratedRange ? formatRatedRange(contest.ratedRange) : null;
  if (contest.isContestUnrated) return 'No (unrated contest)';
  if (contest.isIneligible) return range ? `No (rated only for ${range})` : 'No (division limit)';
  if (range) return `Yes (${range})`;
  return null;
}

function ContestDetailsPage({ contestId, virtualStartTime }) {
  const storeState = useSyncExternalStore(contestStore.subscribe, contestStore.getSnapshot, contestStore.getSnapshot);
  const [handle, setHandle] = useState('');
  const [contest, setContest] = useState(null);
  const [loading, setLoading] = useState(true);

  // Live row from the in-memory store (updates while it is being enriched).
  const liveContest = useMemo(() => storeState.contests.find(c =>
    String(c.contestId) === String(contestId) && c.virtualStartTime === virtualStartTime
  ) || null, [storeState.contests, contestId, virtualStartTime]);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      const { contest: found, handle: foundHandle } = await contestStore.findContest(contestId, virtualStartTime);
      if (cancelled) return;
      setHandle(foundHandle || '');
      if (found) {
        if (isPendingEnrichment(found)) contestStore.prioritize(found.key);
        let perf = found.performanceRating;
        if (perf == null && found.rank > 0 && !found.isTeam && !isPendingEnrichment(found)) {
          try {
            const end = found.contestStartTime && found.contestDurationSeconds
              ? found.contestStartTime + found.contestDurationSeconds : null;
            perf = await getPerformanceRating(found.contestId, found.rank, found.virtualStartTime, { contestEndTime: end });
          } catch (e) { /* show without performance */ }
        }
        if (cancelled) return;
        setContest({ ...found, performanceRating: perf });
      } else {
        setContest(null);
      }
      setLoading(false);
    };
    init();
    return () => { cancelled = true; };
  }, [contestId, virtualStartTime]);

  // Pick up enrichment results that arrive while this page is open.
  useEffect(() => {
    if (liveContest && contest && liveContest.fetchedAt && liveContest.fetchedAt !== contest.fetchedAt) {
      setContest(liveContest);
    }
  }, [liveContest, contest]);

  const problems = useMemo(() => {
    if (!contest) return [];

    const solved = (contest.solvedProblems || []).map(p => ({ ...p, solved: true }));
    const unsolved = (contest.unsolvedProblems || []).map(p => ({ ...p, solved: false }));

    return [...solved, ...unsolved].sort((a, b) => a.index.localeCompare(b.index));
  }, [contest]);

  if (loading) {
    return (
      <>
        <CodeforcesHeader handle={handle} />
        <div id="content">
          <div className="notice">Loading contest details...</div>
        </div>
        <div className="clear"></div>
      </>
    );
  }

  if (!contest) {
    return (
      <>
        <CodeforcesHeader handle={handle} />
        <div id="content">
          <div className="notice" style={{ color: 'red' }}>
            This contest isn&apos;t loaded. Open the contests list to sync your history first.
          </div>
          <div style={{ marginTop: '1em' }}>
            <a href="#/" className="back-link">&#8592; Back to Contests History</a>
          </div>
        </div>
        <div className="clear"></div>
      </>
    );
  }

  return (
    <>
      <CodeforcesHeader handle={handle} />
      <br style={{ clear: 'both' }} />

      <div id="sidebar">
        <div className="roundbox borderTopRound">
          <div className="caption titled">
            &rarr; Contest Details
            <div className="top-links"></div>
          </div>
          <div className="roundbox-content">
            <table className="detail-table">
              <tbody>
                <tr>
                  <td className="label-col">Rank:</td>
                  <td>{contest.rank || '-'}</td>
                </tr>
                <tr>
                  <td className="label-col">Solved:</td>
                  <td>{contest.solvedCount} / {contest.totalProblems}</td>
                </tr>
                <tr>
                  <td className="label-col">Rating:</td>
                  <td>
                    {contest.isTeam ? (
                      <span style={{ color: '#888' }}>-</span>
                    ) : (
                      <>
                        <span className={getRatingColorClass(contest.ratingBefore)}>{contest.ratingBefore ?? '-'}</span>
                        {contest.predictedRatingDelta != null && (
                          <>
                            {' \u2192 '}
                            <span className={getRatingColorClass(contest.predictedRatingAfter)}>{contest.predictedRatingAfter ?? '-'}</span>
                          </>
                        )}
                      </>
                    )}
                  </td>
                </tr>
                {describeRatedStatus(contest) && (
                  <tr>
                    <td className="label-col">Rated:</td>
                    <td>{describeRatedStatus(contest)}</td>
                  </tr>
                )}
                <tr>
                  <td className="label-col">Performance:</td>
                  <td>
                    {contest.isTeam ? (
                      <span style={{ color: '#888' }}>-</span>
                    ) : (
                      <span className={getRatingColorClass(contest.performanceRating)}>
                        {contest.performanceRating != null ? Math.round(contest.performanceRating) : '-'}
                      </span>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="label-col">Delta:</td>
                  <td>
                    {contest.isTeam ? (
                      <span style={{ color: '#888' }}>-</span>
                    ) : (
                      <span className={getDeltaClass(contest.predictedRatingDelta)}>
                        {contest.predictedRatingDelta != null ? formatDelta(contest.predictedRatingDelta) : '-'}
                      </span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {contest.isTeam && (
          <div className="roundbox borderTopRound borderBottomRound" style={{ marginTop: '1.5em' }}>
            <div className="caption titled">
              &rarr; Team Roster
              <div className="top-links"></div>
            </div>
            <div className="roundbox-content">
              {contest.teamName && (
                <div className="stat-row" style={{ marginBottom: '6px' }}>
                  <span className="stat-label">Team:</span>
                  <span className="stat-value" style={{ fontWeight: 'bold' }}>{contest.teamName}</span>
                </div>
              )}
              {contest.teamMembers && contest.teamMembers.length > 0 && (
                <div className="stat-row">
                  <span className="stat-label">Members:</span>
                  <span className="stat-value">
                    {contest.teamMembers.map((member, i) => (
                      <span key={member}>
                        {i > 0 && ', '}
                        <a
                          href={`https://codeforces.com/profile/${member}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {member}
                        </a>
                      </span>
                    ))}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="roundbox borderTopRound borderBottomRound" style={{ marginTop: '1.5em' }}>
          <div className="caption titled">
            &rarr; Actions
            <div className="top-links"></div>
          </div>
          <div className="roundbox-content">
            <table className="detail-table">
              <tbody>
                <tr>
                  <td className="label-col">
                    <a href={getContestUrl(contest.contestId)} target="_blank" rel="noopener noreferrer">
                      Contest Page &raquo;
                    </a>
                  </td>
                </tr>
                <tr>
                  <td className="label-col">
                    <a href={getVirtualStandingsUrl(contest.contestId)} target="_blank" rel="noopener noreferrer">
                      Standings &raquo;
                    </a>
                  </td>
                </tr>
                <tr>
                  <td className="label-col">
                    <a href={getContestPageUrl(contest.contestId, 'standings/friends/true')} target="_blank" rel="noopener noreferrer">
                      Friends Standings &raquo;
                    </a>
                  </td>
                </tr>
                <tr>
                  <td className="label-col">
                    <a href={getContestPageUrl(contest.contestId, 'my')} target="_blank" rel="noopener noreferrer">
                      My Submissions &raquo;
                    </a>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div id="content">
        <div className="caption" style={{ marginBottom: '0.5em' }}>
          <span style={{ fontSize: '1.4rem' }}>
            <a href="#/" style={{ textDecoration: 'none', color: '#333' }}>Contests History</a>
            {' \u2192 '}
            <a href={getContestUrl(contest.contestId)} target="_blank" rel="noopener noreferrer">
              {contest.contestName}
            </a>
          </span>
        </div>

        <div className="datatable">
          <div className="lt">&nbsp;</div>
          <div className="rt">&nbsp;</div>
          <div className="lb">&nbsp;</div>
          <div className="rb">&nbsp;</div>

          <div className="datatable-caption">
            <span className="title">&rarr; Problems</span>
            {isPendingEnrichment(contest) && (
              <span style={{ marginLeft: '1em', fontSize: '1.1rem', color: '#888' }}>(calculating rank &amp; rating&hellip;)</span>
            )}
          </div>

          <div className="datatable-inner">
            <div className="ilt">&nbsp;</div>
            <div className="irt">&nbsp;</div>

            <div style={{ padding: '0.5em', borderBottom: '1px solid #b9b9b9', backgroundColor: '#f8f8f8', fontSize: '1.3rem' }}>
              <strong>Virtual Date:</strong> {formatDateTime(contest.virtualStartTime)} |
              <strong> Official Date:</strong> {formatDateTime(contest.contestStartTime)} |
              <strong> Duration:</strong> {formatDuration(contest.contestDurationSeconds)}
            </div>

            <table>
              <thead>
                <tr>
                  <th className="top left">#</th>
                  <th className="top left">Problem Name</th>
                  <th className="top" style={{ width: '6em' }}>Status</th>
                  <th className="top" style={{ width: '5em' }}>Time</th>
                </tr>
              </thead>
              <tbody>
                {problems.map((p, index) => {
                  let statusText = '-';
                  let statusClass = 'verdict-fail';

                  if (p.solved) {
                    statusText = p.wrongAttempts > 0 ? `+${p.wrongAttempts}` : '+';
                    statusClass = 'verdict-ac';
                  } else if (p.upsolved) {
                    statusText = 'upsolved';
                    statusClass = 'verdict-upsolved';
                  } else if (p.wrongAttempts > 0) {
                    statusText = `-${p.wrongAttempts}`;
                    statusClass = 'verdict-fail';
                  }

                  let timeText = '';
                  if (p.solved) {
                    const elapsedMinutes = Math.floor((p.solvedTimeSeconds - contest.virtualStartTime) / 60);
                    const h = Math.floor(elapsedMinutes / 60);
                    const m = elapsedMinutes % 60;
                    timeText = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
                  } else if (p.upsolved) {
                    timeText = 'Practice';
                  }

                  return (
                    <tr key={p.index} className={index % 2 === 1 ? 'dark' : ''}>
                      <td className="bottom left">
                        <a href={getProblemUrl(contest.contestId, p.index)} target="_blank" rel="noopener noreferrer">
                          {p.index}
                        </a>
                      </td>
                      <td className="bottom left">
                        <a href={getProblemUrl(contest.contestId, p.index)} target="_blank" rel="noopener noreferrer">
                          {p.name}
                        </a>
                      </td>
                      <td className="bottom">
                        <span className={statusClass}>
                          {statusText}
                        </span>
                      </td>
                      <td className="bottom" style={{ color: '#888' }}>
                        {timeText}
                      </td>
                    </tr>
                  );
                })}
                {problems.length === 0 && (
                  <tr>
                    <td colSpan="4" style={{ textAlign: 'center', padding: '2em', color: '#888' }}>
                      No problems found for this contest.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div style={{ marginTop: '1em' }}>
          <a href="#/" className="back-link">&#8592; Back to Contests History</a>
        </div>
      </div>

      <div className="clear"></div>
    </>
  );
}

export default ContestDetailsPage;
