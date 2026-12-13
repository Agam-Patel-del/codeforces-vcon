import React from 'react';
import { clearCache } from '../services/storageService.js';

/**
 * Prevents one malformed cached row (or any render bug) from blanking the
 * whole page, and offers a way out.
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[vcon] UI error:', error, info);
  }

  handleReset = async () => {
    const confirmed = window.confirm('Clear all cached extension data and reload?');
    if (!confirmed) return;
    try {
      await clearCache();
    } finally {
      window.location.hash = '#/';
      window.location.reload();
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div id="content" style={{ marginLeft: 0 }}>
        <div className="error-notice" role="alert">
          <span>&#9888; Something went wrong while showing this page: {String(this.state.error.message || this.state.error)}</span>
          <button className="cf-btn" onClick={() => window.location.reload()} style={{ marginLeft: '10px' }}>
            Reload
          </button>
          <button className="cf-btn" onClick={this.handleReset} style={{ marginLeft: '6px' }}>
            Clear data &amp; reload
          </button>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
