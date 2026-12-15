import { lazy, Suspense } from 'react';
import type { AppRoute, NavigateOptions } from '../app/routing';
import { useStudio } from '../app/StudioContext';
import { Icon } from '../components/Icon';
import { MediaThumb } from '../components/MediaThumb';
import { kindLabel } from '../domain/format';
import type { RouteName } from '../domain/types';

// The editor pulls in the media engine client and codec helpers. Lazy-loading
// keeps those modules out of the initial dashboard bundle.
const MediaEditor = lazy(() =>
  import('../components/MediaEditor').then((module) => ({ default: module.MediaEditor })),
);

interface EditorPageProps {
  route: AppRoute;
  navigate: (name: RouteName, options?: NavigateOptions) => void;
  onAddMedia: () => void;
  onDeviceActivity: () => void;
}

export function EditorPage({ route, navigate, onAddMedia, onDeviceActivity }: EditorPageProps) {
  const { snapshot, actions } = useStudio();
  const { media, activeId } = snapshot;

  const requested = route.mediaId ? media.find((item) => item.id === route.mediaId) : undefined;
  const fallback = media.find((item) => item.id === activeId) ?? media[0] ?? null;
  const selected = requested ?? fallback;
  const staleLink = Boolean(route.mediaId && !requested && selected);

  const showSelected = () => {
    if (!selected) return;
    onDeviceActivity();
    void actions.setActiveMedia(selected.id);
  };

  return (
    <div className="page page--editor">
      <header className="page-head">
        <p className="eyebrow">Media Editor</p>
        <h1>Frame it for 240 × 240.</h1>
        <p className="page-sub">
          Crop, rotate, trim and optimise JPG, PNG and animated GIF media for the 240 × 240
          display — all in your browser. Save the result as a new library copy or explicitly
          replace the original.
        </p>
      </header>

      {media.length === 0 ? (
        <section className="card empty-state empty-state--large">
          <span className="empty-state__icon" aria-hidden="true">
            <Icon name="editor" size={24} />
          </span>
          <h2 className="empty-state__title">Nothing to edit yet</h2>
          <p className="empty-state__copy">
            Add a JPG or PNG to crop, rotate and optimise it, or an animated GIF to trim frames,
            change timing and rebuild a compact 240 × 240 loop.
          </p>
          <div className="empty-state__actions">
            <button type="button" className="btn btn--primary" onClick={onAddMedia}>
              <Icon name="plus" size={16} />
              Add media to edit
            </button>
          </div>
        </section>
      ) : (
        <>
          <div className="editor-strip" role="group" aria-label="Choose media to edit">
            {media.map((item) => {
              const active = selected?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`editor-strip__item${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  aria-label={`Edit ${item.name}`}
                  onClick={() => navigate('editor', { mediaId: item.id, replace: true })}
                >
                  <MediaThumb item={item} alt="" className="editor-strip__thumb" loading="lazy" />
                  <span className="editor-strip__text">
                    <span className="editor-strip__name">{item.name}</span>
                    <span className="editor-strip__meta mono">{kindLabel(item.kind)}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {staleLink && selected && (
            <div className="callout callout--subtle" role="note">
              <span className="callout__icon" aria-hidden="true">
                <Icon name="info" size={15} />
              </span>
              <p>
                That media item is no longer in the library. Showing <strong>{selected.name}</strong>{' '}
                instead.
              </p>
            </div>
          )}

          {selected && (
            <Suspense
              fallback={
                <div className="card editor-loading" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <span>Loading media engine…</span>
                </div>
              }
            >
              <MediaEditor
                key={`${selected.id}-${selected.updatedAt}`}
                item={selected}
                isActive={selected.id === snapshot.activeId}
                onShow={showSelected}
                onOpenLibrary={() => navigate('library')}
              />
            </Suspense>
          )}
        </>
      )}
    </div>
  );
}
