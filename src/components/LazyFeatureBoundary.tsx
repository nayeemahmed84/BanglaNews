import React, { Suspense, type ReactNode } from 'react';

interface FeatureErrorBoundaryProps {
    children: ReactNode;
    onClose?: () => void;
}

interface FeatureErrorBoundaryState {
    hasError: boolean;
}

class FeatureErrorBoundary extends React.Component<FeatureErrorBoundaryProps, FeatureErrorBoundaryState> {
    constructor(props: FeatureErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false };
    }

    static getDerivedStateFromError(): FeatureErrorBoundaryState {
        return { hasError: true };
    }

    componentDidCatch(error: Error) {
        console.error('[LazyFeatureBoundary] Failed to load feature:', error);
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="modal-backdrop" role="alert">
                    <div className="modal-content" style={{ maxWidth: 420, padding: '1.5rem', textAlign: 'center' }}>
                        <h3>ফিচারটি লোড করা যায়নি</h3>
                        <p>অনুগ্রহ করে নেটওয়ার্ক সংযোগ যাচাই করে আবার চেষ্টা করুন।</p>
                        {typeof this.props.onClose === 'function' && (
                            <button
                                type="button"
                                className="btn-primary"
                                onClick={() => {
                                    this.setState({ hasError: false });
                                    this.props.onClose?.();
                                }}
                            >
                                বন্ধ করুন
                            </button>
                        )}
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

interface LazyFeatureBoundaryProps {
    children: ReactNode;
    onClose?: () => void;
    loadingLabel?: string;
}

const LazyFeatureBoundary = ({ children, onClose, loadingLabel = 'লোড হচ্ছে...' }: LazyFeatureBoundaryProps) => (
    <FeatureErrorBoundary onClose={onClose}>
        <Suspense
            fallback={
                <div className="modal-backdrop" role="status" aria-live="polite">
                    <div className="modal-content" style={{ maxWidth: 320, padding: '1.5rem', textAlign: 'center' }}>
                        <p>{loadingLabel}</p>
                    </div>
                </div>
            }
        >
            {children}
        </Suspense>
    </FeatureErrorBoundary>
);

export default LazyFeatureBoundary;
