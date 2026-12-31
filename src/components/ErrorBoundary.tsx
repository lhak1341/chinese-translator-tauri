import React from 'react';
import styles from '../styles/ErrorBoundary.module.css';
import { logger } from '../utils/logger';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** What the fallback means, for a boundary whose placement says more than the generic
   * "unexpected error" text (`App.jsx`'s sits above every tab). */
  description?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
}

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      error: error,
    };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    logger.error('ErrorBoundary caught an error:', error);
    logger.error('Component stack:', errorInfo.componentStack);

    this.setState({
      errorInfo: errorInfo,
    });
  }

  handleReset = (): void => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
    });
  };

  handleReload = (): void => {
    window.location.reload();
  };

  override render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className={styles.container}>
          <div className={styles.errorCard}>
            <h1 className={styles.title}>⚠️ Something went wrong</h1>

            <p className={styles.description}>
              {this.props.description ??
                'The application encountered an unexpected error. This is likely a bug that needs to be fixed.'}
            </p>

            {this.state.error && (
              <details className={styles.errorDetails}>
                <summary className={styles.errorSummary}>Error Details</summary>
                <div className={styles.errorContent}>
                  <strong>Message:</strong>{' '}
                  {this.state.error.message || this.state.error.toString()}
                  {this.state.error.stack && (
                    <>
                      <br />
                      <br />
                      <strong>Stack:</strong>
                      <br />
                      {this.state.error.stack}
                    </>
                  )}
                  {this.state.errorInfo?.componentStack &&
                    process.env.NODE_ENV === 'development' && (
                      <>
                        <br />
                        <br />
                        <strong>Component Stack:</strong>
                        <br />
                        {this.state.errorInfo.componentStack}
                      </>
                    )}
                </div>
              </details>
            )}

            <div className={styles.actions}>
              <button onClick={this.handleReset} className={styles.tryAgainButton}>
                Try Again
              </button>

              <button onClick={this.handleReload} className={styles.reloadButton}>
                Reload Application
              </button>
            </div>

            {/* No "Reload Dictionary" tip: both boundaries (the app root and `App.jsx`'s) sit above
                every tab, so while this shows no Cmd/Ctrl+R handler is mounted to answer it. */}
            <div className={styles.troubleshooting}>
              If the error comes back, quit and reopen the app.
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
