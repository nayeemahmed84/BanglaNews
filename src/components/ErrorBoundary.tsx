import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, AlertCircle } from 'lucide-react';
import { logger } from '../services/logger';
import { captureException } from '../services/sentry';
import { isAppError, isRecoverableError } from '../utils/errors';
import './ErrorBoundary.css';

export interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  onReset?: () => void;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  resetKeys?: unknown[];
  resetOnPropsChange?: boolean;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  recoverable: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null, recoverable: true };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      error,
      recoverable: isAppError(error) ? isRecoverableError(error) : true,
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    logger.error(
      'React Error Boundary caught error',
      { componentStack: errorInfo.componentStack ?? '', errorName: error.name },
      error
    );
    captureException(error, { componentStack: errorInfo.componentStack ?? '' });
    this.props.onError?.(error, errorInfo);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (!this.state.hasError) return;
    if (this.props.resetKeys && this.props.resetKeys.length > 0) {
      const changed = this.props.resetKeys.some((key, i) => key !== prevProps.resetKeys?.[i]);
      if (changed) {
        this.handleRetry();
        return;
      }
    }
    if (this.props.resetOnPropsChange && this.props.children !== prevProps.children) {
      this.handleRetry();
    }
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, error: null, recoverable: true });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="error-boundary" role="alert">
          <div className="error-boundary-card">
            <AlertTriangle size={48} className="error-icon" aria-hidden="true" />
            <h2>অনপেক্ষিত একটি ত্রুটি হয়েছে</h2>
            <p className="error-boundary-message">
              {this.state.error?.message || 'অ্যাপ্লিকেশন লোড করতে সমস্যা হয়েছে।'}
            </p>
            <button type="button" onClick={this.handleRetry} className="retry-btn">
              <RefreshCw size={18} aria-hidden="true" /> আবার চেষ্টা করুন
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export const NetworkErrorBoundary = ({ children }: { children: ReactNode }) => (
  <ErrorBoundary
    fallback={
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <AlertTriangle size={48} className="error-icon" aria-hidden="true" />
          <h2>নেটওয়ার্ক ত্রুটি</h2>
          <p className="error-boundary-message">ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।</p>
          <button type="button" onClick={() => window.location.reload()} className="retry-btn">
            <RefreshCw size={18} aria-hidden="true" /> রিলোড করুন
          </button>
        </div>
      </div>
    }
  >
    {children}
  </ErrorBoundary>
);

export const FeedErrorBoundary = ({
  sourceId,
  children,
}: {
  sourceId: string;
  children: ReactNode;
}) => (
  <ErrorBoundary
    fallback={
      <div className="error-boundary" role="alert">
        <div className="error-boundary-card">
          <AlertCircle size={48} className="error-icon" aria-hidden="true" />
          <h2>ফিড লোড করা যায়নি</h2>
          <p className="error-boundary-message">উৎস: {sourceId}</p>
          <button type="button" onClick={() => window.location.reload()} className="retry-btn">
            <RefreshCw size={18} aria-hidden="true" /> আবার চেষ্টা করুন
          </button>
        </div>
      </div>
    }
  >
    {children}
  </ErrorBoundary>
);

export default ErrorBoundary;
