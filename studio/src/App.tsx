import { useMemo } from 'react';
import { AppShell } from './app/AppShell';
import { StudioProvider } from './app/StudioContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { createGateway, type VluuGateway } from './transport';

interface AppProps {
  /** Injectable for tests; production uses the browser-local simulator in M1. */
  gateway?: VluuGateway;
}

export function App({ gateway }: AppProps = {}) {
  const activeGateway = useMemo(() => gateway ?? createGateway(), [gateway]);

  return (
    <ErrorBoundary>
      <StudioProvider gateway={activeGateway}>
        <AppShell />
      </StudioProvider>
    </ErrorBoundary>
  );
}
