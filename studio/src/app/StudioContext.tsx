/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  DeviceSettings,
  NewMediaInput,
  PlaybackAction,
  ReplaceMediaInput,
  StudioSnapshot,
} from '../domain/types';
import {
  errorMessage,
  type VluuGateway,
} from '../transport/types';
import type { Toast, ToastTone } from './toast';
import { BootScreen } from '../components/BootScreen';
import { ToastViewport } from '../components/ToastViewport';

export interface StudioActions {
  addMedia: (input: NewMediaInput) => Promise<boolean>;
  replaceMedia: (id: string, input: ReplaceMediaInput) => Promise<boolean>;
  renameMedia: (id: string, name: string) => Promise<boolean>;
  deleteMedia: (id: string) => Promise<boolean>;
  reorderMedia: (orderedIds: string[]) => Promise<boolean>;
  setActiveMedia: (id: string | null) => Promise<boolean>;
  updateSettings: (patch: Partial<DeviceSettings>) => Promise<boolean>;
  controlPlayback: (action: PlaybackAction) => Promise<boolean>;
  factoryResetDevice: (confirmationToken: string) => Promise<boolean>;
  resetSimulator: () => Promise<boolean>;
  notify: (message: string, tone?: ToastTone) => void;
}

export interface StudioContextValue {
  snapshot: StudioSnapshot;
  gateway: VluuGateway;
  actions: StudioActions;
  toasts: readonly Toast[];
  dismissToast: (id: number) => void;
}

const StudioContext = createContext<StudioContextValue | null>(null);

type BootStatus = 'loading' | 'ready' | 'error';

interface StudioProviderProps {
  gateway: VluuGateway;
  children: ReactNode;
}

export function StudioProvider({ gateway, children }: StudioProviderProps) {
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);
  const [status, setStatus] = useState<BootStatus>('loading');
  const [bootError, setBootError] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toastSequence = useRef(0);
  const toastTimers = useRef(new Map<number, number>());

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      toastSequence.current += 1;
      const id = toastSequence.current;
      setToasts((current) => [...current.slice(-2), { id, tone, message }]);
      const timer = window.setTimeout(
        () => {
          toastTimers.current.delete(id);
          setToasts((current) => current.filter((toast) => toast.id !== id));
        },
        tone === 'error' ? 5600 : 3600,
      );
      toastTimers.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const boot = useCallback(async () => {
    setStatus('loading');
    setBootError(null);
    try {
      const next = await gateway.init();
      setSnapshot(next);
      setStatus('ready');
    } catch (error) {
      setBootError(
        errorMessage(
          error,
          gateway.kind === 'device'
            ? 'Could not reach the VLUU device. Connect to its Wi-Fi AP and try again.'
            : 'The simulator could not start. Please try again.',
        ),
      );
      setStatus('error');
    }
  }, [gateway]);

  useEffect(() => {
    const unsubscribe = gateway.subscribe((next) => setSnapshot(next));
    void boot();
    return unsubscribe;
  }, [gateway, boot]);

  const runAction = useCallback(
    async (task: () => Promise<StudioSnapshot>): Promise<boolean> => {
      try {
        const next = await task();
        setSnapshot(next);
        return true;
      } catch (error) {
        notify(errorMessage(error), 'error');
        return false;
      }
    },
    [notify],
  );

  const resetSimulator = useCallback(async (): Promise<boolean> => {
    try {
      const next = await gateway.reset();
      setSnapshot(next);
      setStatus('ready');
      setBootError(null);
      return true;
    } catch (error) {
      notify(errorMessage(error, 'The simulator could not be reset.'), 'error');
      return false;
    }
  }, [gateway, notify]);

  const recover = useCallback(async () => {
    setRecovering(true);
    try {
      await resetSimulator();
    } finally {
      setRecovering(false);
    }
  }, [resetSimulator]);

  const controlPlayback = useCallback(
    async (action: PlaybackAction): Promise<boolean> => {
      if (!gateway.controlPlayback) return false;
      return runAction(() => gateway.controlPlayback!(action));
    },
    [gateway, runAction],
  );

  const factoryResetDevice = useCallback(
    async (confirmationToken: string): Promise<boolean> => {
      if (!gateway.factoryReset) {
        notify('Factory reset is only available on a connected VLUU device.', 'error');
        return false;
      }
      return runAction(() => gateway.factoryReset!(confirmationToken));
    },
    [gateway, runAction, notify],
  );

  const actions = useMemo<StudioActions>(
    () => ({
      addMedia: (input: NewMediaInput) => runAction(() => gateway.addMedia(input)),
      replaceMedia: (id: string, input: ReplaceMediaInput) =>
        runAction(() => gateway.replaceMedia(id, input)),
      renameMedia: (id: string, name: string) => runAction(() => gateway.renameMedia(id, name)),
      deleteMedia: (id: string) => runAction(() => gateway.deleteMedia(id)),
      reorderMedia: (orderedIds: string[]) => runAction(() => gateway.reorderMedia(orderedIds)),
      setActiveMedia: (id: string | null) => runAction(() => gateway.setActiveMedia(id)),
      updateSettings: (patch: Partial<DeviceSettings>) =>
        runAction(() => gateway.updateSettings(patch)),
      controlPlayback,
      factoryResetDevice,
      resetSimulator,
      notify,
    }),
    [gateway, runAction, controlPlayback, factoryResetDevice, resetSimulator, notify],
  );

  const value = useMemo<StudioContextValue | null>(() => {
    if (!snapshot) return null;
    return { snapshot, gateway, actions, toasts, dismissToast };
  }, [snapshot, gateway, actions, toasts, dismissToast]);

  if (status !== 'ready' || !value) {
    return (
      <>
        <BootScreen
          kind={gateway.kind}
          error={status === 'error' ? bootError : null}
          busy={recovering}
          onRetry={() => void boot()}
          onReset={gateway.kind === 'simulator' ? () => void recover() : undefined}
        />
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  return (
    <StudioContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </StudioContext.Provider>
  );
}

export function useStudio(): StudioContextValue {
  const context = useContext(StudioContext);
  if (!context) {
    throw new Error('useStudio must be used inside StudioProvider.');
  }
  return context;
}
