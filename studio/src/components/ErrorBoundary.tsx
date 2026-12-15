import { Component, type ErrorInfo, type ReactNode } from 'react';
import { BootScreen } from './BootScreen';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/** Last-resort fallback for unexpected render errors; keeps a clear recovery path. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('VLUU Studio render error', error, info);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <BootScreen
          error="Something went wrong while rendering Studio. Reload to return to the simulator — your saved media and settings stay in this browser."
          onRetry={() => window.location.reload()}
        />
      );
    }
    return this.props.children;
  }
}
