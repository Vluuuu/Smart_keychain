import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import { useMediaQuery } from './useMediaQuery';
import { routeTitle, useHashRoute } from './routing';
import { useStudio } from './StudioContext';
import { DeviceDrawer } from '../components/DeviceDrawer';
import { DevicePanel } from '../components/DevicePanel';
import { MobileNav } from '../components/MobileNav';
import { Sidebar } from '../components/Sidebar';
import { Topbar } from '../components/Topbar';
import { UploadDialog } from '../components/UploadDialog';
import { ACCEPTED_FILE_ATTRIBUTE } from '../domain/constants';
import { EditorPage } from '../pages/EditorPage';
import { LibraryPage } from '../pages/LibraryPage';
import { OverviewPage } from '../pages/OverviewPage';
import { SettingsPage } from '../pages/SettingsPage';

export function AppShell() {
  const { snapshot, gateway, actions } = useStudio();
  const { route, navigate } = useHashRoute();

  const showSidebar = useMediaQuery('(min-width: 1024px)');
  const showRail = useMediaQuery('(min-width: 1320px)');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<File[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isDevice = snapshot.device.transport === 'device';
  const [simAsleep, setSimAsleep] = useState(false);
  const [activityNonce, setActivityNonce] = useState(0);
  const asleep = isDevice ? Boolean(snapshot.playback?.asleep) : simAsleep;

  /** Explicit user interaction wakes the display and restarts the idle timer. */
  const registerActivity = useCallback(() => {
    if (isDevice) {
      if (snapshot.playback?.asleep) {
        void actions.controlPlayback('wake');
      }
      return;
    }
    setSimAsleep(false);
    setActivityNonce((value) => value + 1);
  }, [isDevice, snapshot.playback?.asleep, actions]);

  const wake = registerActivity;

  // Idle sleep timer (simulator only; real device owns its own sleep timer).
  useEffect(() => {
    if (isDevice) return;
    setSimAsleep(false);
    const timeout = snapshot.settings.sleepTimeoutSec;
    if (timeout <= 0) return;
    const timer = window.setTimeout(() => setSimAsleep(true), timeout * 1000);
    return () => window.clearTimeout(timer);
  }, [
    isDevice,
    snapshot.settings.sleepTimeoutSec,
    snapshot.settings.brightness,
    snapshot.settings.slideshowEnabled,
    snapshot.settings.slideshowIntervalSec,
    activityNonce,
  ]);

  // Automatic slideshow (simulator only; real device owns standalone playback).
  const slideshowEnabled = snapshot.settings.slideshowEnabled;
  const slideshowIntervalSec = snapshot.settings.slideshowIntervalSec;
  useEffect(() => {
    if (isDevice || !slideshowEnabled || asleep || snapshot.media.length < 2) return;

    const timer = window.setInterval(() => {
      const live = gateway.getSnapshot();
      if (live.media.length < 2) return;
      const currentIndex = live.media.findIndex((item) => item.id === live.activeId);
      const next = live.media[(currentIndex + 1) % live.media.length];
      if (next && next.id !== live.activeId) {
        void actions.setActiveMedia(next.id);
      }
    }, slideshowIntervalSec * 1000);

    return () => window.clearInterval(timer);
  }, [
    isDevice,
    slideshowEnabled,
    slideshowIntervalSec,
    snapshot.media.length,
    asleep,
    gateway,
    actions,
  ]);

  const stepMedia = useCallback(
    (delta: 1 | -1) => {
      if (asleep) {
        wake();
        return;
      }
      if (isDevice) {
        void actions.controlPlayback(delta > 0 ? 'next' : 'prev');
        return;
      }
      setActivityNonce((value) => value + 1);

      const { media, activeId } = snapshot;
      if (media.length === 0) return;
      const currentIndex = media.findIndex((item) => item.id === activeId);
      const base = currentIndex < 0 ? 0 : currentIndex;
      const next = media[(base + delta + media.length) % media.length];
      if (next && next.id !== activeId) {
        void actions.setActiveMedia(next.id);
      }
    },
    [asleep, wake, isDevice, snapshot, actions],
  );

  const toggleSlideshow = useCallback(() => {
    if (asleep) {
      wake();
      return;
    }
    if (snapshot.media.length < 2) return;
    void actions.updateSettings({ slideshowEnabled: !snapshot.settings.slideshowEnabled });
  }, [asleep, wake, snapshot.media.length, snapshot.settings.slideshowEnabled, actions]);

  // Keyboard shortcuts mirror the device keys and slideshow control. Ignored
  // while typing, while a modal/drawer is open, or inside the editor canvas.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;

      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [data-arrow-keys-local="true"]',
        )
      ) {
        return;
      }

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepMedia(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepMedia(1);
      } else if (event.code === 'Space') {
        if (event.repeat) return;
        if (target?.closest('button, a, [role="button"], [role="switch"]')) return;
        event.preventDefault();
        toggleSlideshow();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stepMedia, toggleSlideshow]);

  useEffect(() => {
    document.title = routeTitle(route);
  }, [route]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.name]);

  const openFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) setUploadFiles(files);
  };

  const openUpload = (files: File[]) => {
    if (files.length > 0) setUploadFiles(files);
  };

  const openSettingsFromDevice = () => {
    setDrawerOpen(false);
    navigate('settings');
  };

  const inlineDevice = !showRail ? (
    <DevicePanel
      variant="inline"
      asleep={asleep}
      onWake={wake}
      onPrev={() => stepMedia(-1)}
      onNext={() => stepMedia(1)}
      onToggleSlideshow={toggleSlideshow}
      onOpenSettings={openSettingsFromDevice}
    />
  ) : null;

  let page: ReactNode;
  if (route.name === 'library') {
    page = (
      <LibraryPage
        navigate={navigate}
        onAddMedia={openFilePicker}
        onFiles={openUpload}
        onDeviceActivity={registerActivity}
      />
    );
  } else if (route.name === 'editor') {
    page = (
      <EditorPage
        route={route}
        navigate={navigate}
        onAddMedia={openFilePicker}
        onDeviceActivity={registerActivity}
      />
    );
  } else if (route.name === 'settings') {
    page = <SettingsPage />;
  } else {
    page = (
      <OverviewPage
        navigate={navigate}
        onAddMedia={openFilePicker}
        onDeviceActivity={registerActivity}
        inlineDevice={inlineDevice}
      />
    );
  }

  return (
    <div className={`app${showSidebar ? ' has-sidebar' : ''}${showRail ? ' has-rail' : ''}`}>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to content
      </a>

      {showSidebar && <Sidebar route={route} />}

      <div className="app__main">
        <Topbar
          route={route}
          showBrand={!showSidebar}
          showDeviceButton={!showRail}
          onOpenDevice={() => setDrawerOpen(true)}
          onAddMedia={openFilePicker}
        />
        <main id="main" className="app__content" tabIndex={-1} key={route.name}>
          {page}
        </main>
      </div>

      {showRail && (
        <aside className="device-rail" aria-label="Device preview">
          <DevicePanel
            variant="rail"
            asleep={asleep}
            onWake={wake}
            onPrev={() => stepMedia(-1)}
            onNext={() => stepMedia(1)}
            onToggleSlideshow={toggleSlideshow}
            onOpenSettings={openSettingsFromDevice}
          />
        </aside>
      )}

      {!showSidebar && <MobileNav route={route} />}

      <DeviceDrawer
        open={drawerOpen && !showRail}
        onClose={() => setDrawerOpen(false)}
        asleep={asleep}
        onWake={wake}
        onPrev={() => stepMedia(-1)}
        onNext={() => stepMedia(1)}
        onToggleSlideshow={toggleSlideshow}
        onOpenSettings={openSettingsFromDevice}
      />

      {uploadFiles && (
        <UploadDialog open files={uploadFiles} onClose={() => setUploadFiles(null)} />
      )}

      <input
        ref={fileInputRef}
        className="file-input"
        type="file"
        accept={ACCEPTED_FILE_ATTRIBUTE}
        multiple
        tabIndex={-1}
        aria-hidden="true"
        data-testid="file-input"
        onChange={handleFileInput}
      />
    </div>
  );
}
