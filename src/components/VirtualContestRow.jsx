import React from 'react';
import { formatDate } from '../utils/dates.js';
import { getRatingColorClass, formatDelta, getDeltaClass } from '../utils/rating.js';
import { getContestUrl } from '../utils/contest.js';
import { formatRatedRange } from '../utils/eligibility.js';

function VirtualContestRow({ contest, index, handle, onClick }) {
  const {
    contestId,
    contestName,
    contestStartTime,
    virtualStartTime,
    rank,
    solvedCount,
    totalProblems,
    ratingBefore,
    predictedRatingDelta
  } = contest;

  const handleRowClick = (e) => {
    if (e.target.closest && e.target.closest('a')) return;
    onClick();
  };

  const handleKeyDown = (e) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick();
    }
  };

  const renderBadge = () => {
    if (contest.participationType === 'unrated') {
      return (
        <span className="unrated-subtext" title="Out of Competition / Unrated Live">
          (unrated)
        </span>
      );
    }
    if (contest.isContestUnrated) {
      return (
        <span className="unrated-subtext" title="This contest was unrated for everyone">
          (unrated)
        </span>
      );
    }
    if (contest.isIneligible) {
      const title = contest.eligibilitySource === 'results' && contest.ratedRange
        ? `Ineligible: this contest was rated only for ${formatRatedRange(contest.ratedRange)}`
        : 'Ineligible for rating change due to division limit';
      return (
        <span className="unrated-subtext" title={title}>
          (ineligible)
        </span>
      );
    }
    return null;
  };

  return (
    <tr
      onClick={handleRowClick}
      onKeyDown={handleKeyDown}
      tabIndex={0}
      aria-label={`Open details for ${contestName}`}
      className={`clickable-row${index % 2 === 1 ? ' dark' : ''}`}
      style={{ cursor: 'pointer' }}
    >
      <td className="bottom">{index + 1}</td>
      <td className="left bottom">
        <a
          href={getContestUrl(contestId)}
          target="_blank"
          rel="noopener noreferrer"
          title={contestName}
        >
          {contestName}
        </a>
        {' '}
        {renderBadge()}
      </td>
      <td className="bottom">{formatDate(contestStartTime)}</td>
      <td className="bottom">{formatDate(virtualStartTime)}</td>
      <td className="bottom">
        <a
          href={`https://codeforces.com/contest/${contestId}/standings`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {rank ?? '-'}
        </a>
        {rank == null && contest.enrichError && (
          <span className="row-retry-hint" title="Couldn't load standings from Codeforces. It will be retried on the next sync."> ?</span>
        )}
      </td>
      <td className="bottom">
        <a
          href={`https://codeforces.com/contest/${contestId}/my`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {`${solvedCount ?? 0} / ${totalProblems ?? '?'}`}
        </a>
      </td>
      <td className="bottom">
        {contest.isTeam ? (
          <span style={{ color: '#888' }}>-</span>
        ) : contest.predictedRatingDelta == null ? (
          <span className={getRatingColorClass(ratingBefore)}>{ratingBefore ?? '-'}</span>
        ) : (
          <>
            <span className={getRatingColorClass(ratingBefore)}>{ratingBefore ?? '-'}</span>
            {' \u2192 '}
            <span className={getRatingColorClass(contest.predictedRatingAfter)}>{contest.predictedRatingAfter ?? '-'}</span>
          </>
        )}
      </td>
      <td className="bottom">
        {contest.isTeam ? (
          <span style={{ color: '#888' }}>-</span>
        ) : (
          <span className={getRatingColorClass(contest.performanceRating)}>
            {contest.performanceRating != null ? Math.round(contest.performanceRating) : '-'}
          </span>
        )}
      </td>
      <td className="bottom">
        {contest.isTeam ? (
          <span style={{ color: '#888' }}>-</span>
        ) : (
          <span className={getDeltaClass(predictedRatingDelta)}>
            {predictedRatingDelta != null ? formatDelta(predictedRatingDelta) : '-'}
          </span>
        )}
      </td>
    </tr>
  );
}

export default VirtualContestRow;
