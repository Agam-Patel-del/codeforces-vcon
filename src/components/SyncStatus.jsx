import React from 'react';

/**
 * Shows enrichment progress. Codeforces limits API usage to roughly one
 * request every two seconds, so large histories take a while on first load;
 * this tells the user what is happening instead of showing blank cells.
 */
function SyncStatus({ syncing, done, total }) {
  if (!total) return null;
  const pending = total - done;
  if (pending <= 0 && !syncing) return null;

  const percent = Math.round((done / total) * 100);
  return (
    <div className="sync-status" role="status" aria-live="polite">
      <div className="sync-status__text">
        {pending > 0 ? (
          <>
            Calculating ranks &amp; ratings: <strong>{done}</strong> / {total} contests
            <span className="sync-status__hint">
              {' '}(Codeforces allows about one API request every 2 seconds, so the first sync can take a while. Results are cached.)
            </span>
          </>
        ) : (
          <>Checking Codeforces for new contests&hellip;</>
        )}
      </div>
      {pending > 0 && (
        <div className="sync-status__bar" aria-hidden="true">
          <div className="sync-status__fill" style={{ width: `${percent}%` }} />
        </div>
      )}
    </div>
  );
}

export default SyncStatus;
