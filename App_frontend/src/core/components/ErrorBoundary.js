import React from 'react';
import { checkForUpdate } from '../appUpdate';

// Simple, accessible React Error Boundary used by App.js
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    // Log for developers (could be sent to a remote logger)
    // eslint-disable-next-line no-console
    console.error('ErrorBoundary caught an error:', error, info);
    // A part of the app that cannot be loaded is what an old page meets after an update
    if (/ChunkLoadError|Loading (CSS )?chunk/i.test(`${error && error.name} ${error && error.message}`)) checkForUpdate();
  }

  handleReload = () => {
    if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    } else {
      this.setState({ hasError: false, error: null });
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div role="alert" aria-live="assertive" style={{ padding: '2rem', textAlign: 'center' }}>
          <h1 style={{ marginBottom: '0.5rem' }}>Something went wrong</h1>
          <p style={{ marginTop: 0, color: 'var(--ink-muted)' }}>
            An unexpected error occurred while rendering this page.
          </p>
          {process.env.NODE_ENV !== 'production' && this.state.error && (
            <pre
              style={{
                textAlign: 'left',
                background: 'var(--surface-alt)',
                padding: '1rem',
                borderRadius: '6px',
                overflowX: 'auto',
                maxWidth: '900px',
                margin: '1rem auto',
                border: '1px solid var(--line)',
              }}
            >
              {String((this.state.error && this.state.error.stack) || this.state.error)}
            </pre>
          )}
          <button onClick={this.handleReload} style={{ padding: '0.6rem 1rem' }}>
            Reload
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
