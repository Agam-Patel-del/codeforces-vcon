import React, { useState, useEffect } from 'react';
import VirtualContests from './pages/VirtualContests.jsx';
import ContestDetailsPage from './pages/ContestDetailsPage.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';

function App() {
  const [currentHash, setCurrentHash] = useState(window.location.hash);

  useEffect(() => {
    const handleHashChange = () => setCurrentHash(window.location.hash);
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const renderPage = () => {
    const hash = currentHash.replace(/^#\/?/, '');

    if (hash.startsWith('contest/')) {
      const parts = hash.split('/');
      const virtualStartTime = parseInt(parts[2], 10);
      if (parts.length >= 3 && parts[1] && Number.isFinite(virtualStartTime)) {
        return <ContestDetailsPage contestId={parts[1]} virtualStartTime={virtualStartTime} />;
      }
    }

    // The list page keeps its data in a session store, so coming back from a
    // details page never re-fetches or loses rows.
    return <VirtualContests />;
  };

  return (
    <div id="body">
      <ErrorBoundary key={currentHash}>
        {renderPage()}
      </ErrorBoundary>
      <div className="vcon-footer">
        Codeforces Vcon is an independent, open-source project and is not affiliated with or endorsed by Codeforces.
        Data comes from the public <a href="https://codeforces.com/apiHelp" target="_blank" rel="noopener noreferrer">Codeforces API</a>.
      </div>
    </div>
  );
}

export default App;
