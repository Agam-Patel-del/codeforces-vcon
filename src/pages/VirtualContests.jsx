import React, { useState, useEffect, useMemo, useCallback, useSyncExternalStore } from 'react';
import CodeforcesHeader from '../components/CodeforcesHeader.jsx';
import HandleInput from '../components/HandleInput.jsx';
import ContestStats from '../components/ContestStats.jsx';
import ContestFilters from '../components/ContestFilters.jsx';
import PerformanceGraph from '../components/PerformanceGraph.jsx';
import VirtualContestTable from '../components/VirtualContestTable.jsx';
import Pagination from '../components/Pagination.jsx';
import LoadingState from '../components/LoadingState.jsx';
import ErrorState from '../components/ErrorState.jsx';
import SyncStatus from '../components/SyncStatus.jsx';
import * as contestStore from '../services/contestStore.js';
import { isPendingEnrichment } from '../services/virtualContestService.js';
import { getContestType, isCombinedDiv1Div2Contest } from '../utils/contest.js';
import { formatDateTime } from '../utils/dates.js';

const ITEMS_PER_PAGE = 50;

function VirtualContests() {
  const {
    handle,
    contests,
    loading,
    error,
    warning,
    lastSync,
    syncing
  } = useSyncExternalStore(contestStore.subscribe, contestStore.getSnapshot, contestStore.getSnapshot);
  const [dismissedWarning, setDismissedWarning] = useState(null);

  // Filters
  const [typeFilter, setTypeFilter] = useState('all');
  const [filter, setFilter] = useState('all');
  const [solvedFilter, setSolvedFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  // Load the stored handle once per session (no-op when coming back from a
  // details page: the store still holds everything in memory).
  useEffect(() => {
    contestStore.init();
  }, []);

  const handleLoad = (newHandle) => {
    if (!newHandle) return;
    contestStore.loadHandle(newHandle);
  };

  const handleForceRefresh = () => {
    contestStore.forceRefresh();
  };

  const handleClearData = async () => {
    const confirmed = window.confirm(
      'Are you sure you want to delete all cached data?\n\nThis will clear all stored contests, ratings, and handle history from the extension.'
    );
    if (!confirmed) return;
    await contestStore.clearAllData();
  };

  const enrichmentProgress = useMemo(() => {
    const total = contests.length;
    let pending = 0;
    for (const c of contests) if (isPendingEnrichment(c)) pending++;
    return { total, done: total - pending, pending };
  }, [contests]);

  const visibleWarning = warning && warning !== dismissedWarning ? warning : null;

  const allFilteredContests = useMemo(() => {
    return contests.filter(c => {
      const isGym = (c.contestId && c.contestId >= 100000) || c.contestType === 'gym';
      const pType = c.participationType || (c.isUnrated ? 'unrated' : 'virtual');

      // Participation type filter
      if (c.isTeam && typeFilter !== 'team') return false;
      if (typeFilter === 'all-no-gym' && isGym) return false;
      if (typeFilter === 'virtual' && pType !== 'virtual') return false;
      if (typeFilter === 'virtual-no-gym' && (pType !== 'virtual' || isGym)) return false;
      if (typeFilter === 'unrated' && pType !== 'unrated') return false;
      if (typeFilter === 'team' && !c.isTeam) return false;
      if (typeFilter === 'gym' && !isGym) return false;

      // Division filter
      if (filter !== 'all') {
        const div = getContestType(c.contestName, c.contestId);
        if (filter === 'div1' || filter === 'div2') {
          const isCombined = isCombinedDiv1Div2Contest(c.contestName);
          if (!isCombined && div !== filter) return false;
        } else if (div !== filter) {
          return false;
        }
      }

      // Solved count filter
      if (solvedFilter !== 'all') {
        const solved = typeof c.solvedCount === 'number' ? c.solvedCount : (parseInt(c.solvedCount, 10) || 0);
        if (solvedFilter === '0-2' && solved > 2) return false;
        if (solvedFilter === '3-4' && (solved < 3 || solved > 4)) return false;
        if (solvedFilter === '5+' && solved < 5) return false;
      }

      // Search term
      if (search) {
        const term = search.toLowerCase().trim();
        const cName = (c.contestName || '').toLowerCase();
        const cIdStr = (c.contestId || '').toString();
        if (!cName.includes(term) && !cIdStr.includes(term)) {
          return false;
        }
      }

      return true;
    });
  }, [contests, typeFilter, filter, solvedFilter, search]);

  const sortedContests = useMemo(() => {
    const list = [...allFilteredContests];
    list.sort((a, b) => {
      let valA, valB;
      switch (sort) {
        case 'newest':
          return (b.virtualStartTime || 0) - (a.virtualStartTime || 0);
        case 'oldest':
          return (a.virtualStartTime || 0) - (b.virtualStartTime || 0);
        case 'contest-newest':
          return (b.contestStartTime || 0) - (a.contestStartTime || 0);
        case 'contest-oldest':
          return (a.contestStartTime || 0) - (b.contestStartTime || 0);
        case 'best-rank':
          valA = a.rank || Infinity;
          valB = b.rank || Infinity;
          return valA - valB;
        case 'worst-rank':
          valA = a.rank || -Infinity;
          valB = b.rank || -Infinity;
          return valB - valA;
        case 'most-solved':
          return (b.solvedCount || 0) - (a.solvedCount || 0);
        case 'least-solved':
          return (a.solvedCount || 0) - (b.solvedCount || 0);
        case 'highest-delta':
          valA = a.predictedRatingDelta ?? -Infinity;
          valB = b.predictedRatingDelta ?? -Infinity;
          return valB - valA;
        case 'lowest-delta':
          valA = a.predictedRatingDelta ?? Infinity;
          valB = b.predictedRatingDelta ?? Infinity;
          return valA - valB;
        case 'best-perf':
          valA = a.performanceRating ?? -Infinity;
          valB = b.performanceRating ?? -Infinity;
          return valB - valA;
        case 'worst-perf':
          valA = a.performanceRating ?? Infinity;
          valB = b.performanceRating ?? Infinity;
          return valA - valB;
        default:
          return 0;
      }
    });
    return list;
  }, [allFilteredContests, sort]);

  const sortedByDate = useMemo(() => {
    return [...allFilteredContests].sort((a, b) => (a.virtualStartTime || 0) - (b.virtualStartTime || 0));
  }, [allFilteredContests]);

  const paginatedContests = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return sortedContests.slice(start, start + ITEMS_PER_PAGE);
  }, [sortedContests, currentPage]);

  const totalPages = Math.ceil(sortedContests.length / ITEMS_PER_PAGE);

  // Enrich what's on screen first.
  useEffect(() => {
    contestStore.setPriorityKeys(paginatedContests.map(c => c.key));
  }, [paginatedContests]);

  useEffect(() => {
    setCurrentPage(1);
  }, [typeFilter, filter, solvedFilter, sort, search, handle]);

  const handleContestClick = useCallback((contest) => {
    window.location.hash = `#/contest/${contest.contestId}/${contest.virtualStartTime}`;
  }, []);

  const getPageTitle = () => {
    switch (typeFilter) {
      case 'virtual': return 'Virtual Contests History';
      case 'virtual-no-gym': return 'Virtual Contests (without Gym)';
      case 'all-no-gym': return 'Contests History (without Gym)';
      case 'solo': return 'Solo Contests History';
      case 'unrated': return 'Unrated Contests History';
      case 'team': return 'Team Contests History';
      case 'gym': return 'Gym Contests History';
      default: return 'Virtual & Unrated Contests History';
    }
  };

  return (
    <>
      <CodeforcesHeader handle={handle} />
      <br style={{ clear: 'both' }} />

      <div id="sidebar">
        <HandleInput handle={handle} onLoad={handleLoad} loading={loading} />
        {!loading && !error && contests.length > 0 && (
          <>
            <ContestStats contests={allFilteredContests} />
            <ContestFilters
              typeFilter={typeFilter}
              filter={filter}
              solvedFilter={solvedFilter}
              sort={sort}
              search={search}
              onTypeFilterChange={setTypeFilter}
              onFilterChange={setFilter}
              onSolvedFilterChange={setSolvedFilter}
              onSortChange={setSort}
              onSearchChange={setSearch}
            />
          </>
        )}
      </div>

      <div id="content">
        <div className="section-title">{getPageTitle()}{handle ? ` \u2014 ${handle}` : ''}</div>

        {loading && (
          <LoadingState message="Discovering virtual contests..." />
        )}
        
        {error && <ErrorState error={error} onRetry={() => contestStore.retry()} />}

        {visibleWarning && (
          <div className="warning-notice">
            <span>&#9888; {visibleWarning}</span>
            <button className="cf-btn" onClick={() => contestStore.retry()} style={{ marginLeft: '10px' }}>
              Retry
            </button>
            <button className="cf-btn" onClick={() => setDismissedWarning(warning)} style={{ marginLeft: '6px' }}>
              Dismiss
            </button>
          </div>
        )}
        
        {!loading && !error && contests.length > 0 && (
          <>
            <SyncStatus
              syncing={syncing}
              done={enrichmentProgress.done}
              total={enrichmentProgress.total}
            />
            <PerformanceGraph contests={sortedContests} sort={sort} />
            
             <VirtualContestTable 
               contests={paginatedContests} 
               sort={sort} 
               handle={handle}
               typeFilter={typeFilter}
               onSortChange={setSort}
               onContestClick={handleContestClick}
               totalContests={sortedContests.length}
             />
            
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', flexWrap: 'wrap', gap: '8px' }}>
              <Pagination 
                currentPage={currentPage} 
                totalPages={totalPages} 
                onPageChange={setCurrentPage}
                totalItems={sortedContests.length}
                itemsPerPage={ITEMS_PER_PAGE}
              />
              
              <div style={{ fontSize: '1.1rem', color: '#888' }}>
                Last synced: {lastSync ? formatDateTime(Math.floor(lastSync / 1000)) : 'Never'}
                {' '}
                <button className="cf-btn" onClick={handleForceRefresh} style={{ marginLeft: '6px' }} title="Delete current handle's data and completely rebuild the graph">
                  Force Refresh
                </button>
                <button
                  className="cf-btn"
                  onClick={handleClearData}
                  style={{ marginLeft: '6px', color: '#b91c1c' }}
                  title="Delete all cached contest data and reset the extension"
                >
                  Clear Data
                </button>
              </div>
            </div>
          </>
        )}

        {!loading && !error && handle && contests.length === 0 && (
          <div className="notice" style={{ marginTop: '15px' }}>
            No contests found for <strong>{handle}</strong>. Try entering a different handle.
          </div>
        )}

        {!loading && !error && !handle && (
          <div className="notice" style={{ marginTop: '15px' }}>
            Enter a Codeforces handle in the sidebar to view contests history.
          </div>
        )}
      </div>
      <div className="clear"></div>
    </>
  );
}

export default VirtualContests;
