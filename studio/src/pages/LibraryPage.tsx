import { useMemo, useState, type DragEvent } from 'react';
import type { NavigateOptions } from '../app/routing';
import { useStudio } from '../app/StudioContext';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon } from '../components/Icon';
import { MediaCard } from '../components/MediaCard';
import { RenameDialog } from '../components/RenameDialog';
import { pluralize } from '../domain/format';
import type { MediaKind, RouteName } from '../domain/types';

type FilterValue = 'all' | MediaKind;
type SortValue = 'custom' | 'newest' | 'name' | 'size';

interface LibraryPageProps {
  navigate: (name: RouteName, options?: NavigateOptions) => void;
  onAddMedia: () => void;
  onFiles: (files: File[]) => void;
  onDeviceActivity: () => void;
}

const FILTERS: readonly { value: FilterValue; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'jpeg', label: 'JPG' },
  { value: 'png', label: 'PNG' },
  { value: 'gif', label: 'GIF' },
];

const SORTS: readonly { value: SortValue; label: string }[] = [
  { value: 'custom', label: 'Custom order' },
  { value: 'newest', label: 'Newest first' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'size', label: 'Largest first' },
];

function hasDraggedFiles(event: DragEvent<HTMLElement>): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

export function LibraryPage({ navigate, onAddMedia, onFiles, onDeviceActivity }: LibraryPageProps) {
  const { snapshot, actions } = useStudio();
  const { notify } = actions;
  const { media } = snapshot;

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterValue>('all');
  const [sort, setSort] = useState<SortValue>('custom');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [fileDragDepth, setFileDragDepth] = useState(0);
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const filtering = filter !== 'all' || normalizedQuery.length > 0;

  const visible = useMemo(() => {
    let list = media.filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false;
      if (!normalizedQuery) return true;
      return (
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.fileName.toLowerCase().includes(normalizedQuery)
      );
    });

    if (sort === 'newest') list = [...list].sort((a, b) => b.createdAt - a.createdAt);
    else if (sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'size') list = [...list].sort((a, b) => b.size - a.size);

    return list;
  }, [media, filter, normalizedQuery, sort]);

  const canReorder = sort === 'custom' && !filtering && media.length > 1;
  const renameTarget = media.find((item) => item.id === renameTargetId) ?? null;
  const deleteTarget = media.find((item) => item.id === deleteTargetId) ?? null;

  const counts: Record<FilterValue, number> = useMemo(
    () => ({
      all: media.length,
      jpeg: media.filter((item) => item.kind === 'jpeg').length,
      png: media.filter((item) => item.kind === 'png').length,
      gif: media.filter((item) => item.kind === 'gif').length,
    }),
    [media],
  );

  const showMedia = (id: string) => {
    onDeviceActivity();
    void actions.setActiveMedia(id);
  };

  const moveMedia = (id: string, direction: -1 | 1) => {
    const ids = media.map((item) => item.id);
    const index = ids.indexOf(id);
    const swapWith = index + direction;
    if (index < 0 || swapWith < 0 || swapWith >= ids.length) return;
    const next = [...ids];
    const a = next[index];
    const b = next[swapWith];
    if (a === undefined || b === undefined) return;
    next[index] = b;
    next[swapWith] = a;
    void actions.reorderMedia(next);
  };

  const moveBefore = (sourceId: string, targetId: string) => {
    const ids = media.map((item) => item.id);
    if (!ids.includes(sourceId) || !ids.includes(targetId) || sourceId === targetId) return;
    const withoutSource = ids.filter((id) => id !== sourceId);
    const targetIndex = withoutSource.indexOf(targetId);
    if (targetIndex < 0) return;
    const next = [...withoutSource.slice(0, targetIndex), sourceId, ...withoutSource.slice(targetIndex)];
    void actions.reorderMedia(next);
  };

  const handleCardDragStart = (event: DragEvent<HTMLElement>, id: string) => {
    if (!canReorder) return;
    setDraggingId(id);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    }
  };

  const handleCardDragOver = (event: DragEvent<HTMLElement>, targetId: string) => {
    if (!canReorder || !draggingId || draggingId === targetId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (dragOverId !== targetId) setDragOverId(targetId);
  };

  const handleCardDrop = (event: DragEvent<HTMLElement>, targetId: string) => {
    if (!canReorder) return;
    event.preventDefault();
    const sourceId = draggingId ?? event.dataTransfer?.getData('text/plain') ?? '';
    setDraggingId(null);
    setDragOverId(null);
    if (sourceId) moveBefore(sourceId, targetId);
  };

  const clearFilters = () => {
    setQuery('');
    setFilter('all');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    const name = deleteTarget.name;
    const wasActive = deleteTarget.id === snapshot.activeId;
    const ok = await actions.deleteMedia(deleteTarget.id);
    setDeleting(false);
    if (ok) {
      setDeleteTargetId(null);
      notify(`Deleted “${name}” from the simulator library.`, 'success');
      if (wasActive) onDeviceActivity();
    }
  };

  const emptyLibrary = media.length === 0;
  const emptyResults = !emptyLibrary && visible.length === 0;

  return (
    <div
      className="page page--library"
      onDragEnter={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        setFileDragDepth((depth) => depth + 1);
      }}
      onDragOver={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!hasDraggedFiles(event)) return;
        setFileDragDepth((depth) => Math.max(0, depth - 1));
      }}
      onDrop={(event) => {
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        setFileDragDepth(0);
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (files.length > 0) onFiles(files);
      }}
    >
      <header className="page-head">
        <p className="eyebrow">Media Library</p>
        <h1>Everything on your keychain.</h1>
        <p className="page-sub">
          JPG, PNG and animated GIF, validated in your browser before they reach the simulator. Library
          order is playback order.
        </p>
      </header>

      <section className="card library-toolbar" aria-label="Library controls">
        <div className="library-toolbar__row">
          <div className="search">
            <span className="search__icon" aria-hidden="true">
              <Icon name="search" size={16} />
            </span>
            <input
              type="search"
              className="search__input"
              placeholder="Search media"
              aria-label="Search media"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
            {query.length > 0 && (
              <button
                type="button"
                className="search__clear"
                onClick={() => setQuery('')}
                aria-label="Clear search"
              >
                <Icon name="x" size={14} />
              </button>
            )}
          </div>

          <div className="filter-group" role="group" aria-label="Filter by format">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`filter-chip${filter === option.value ? ' is-active' : ''}`}
                aria-pressed={filter === option.value}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
                <span className="filter-chip__count mono">{counts[option.value]}</span>
              </button>
            ))}
          </div>

          <div className="select-wrap">
            <label className="sr-only" htmlFor="library-sort">
              Sort media
            </label>
            <select
              id="library-sort"
              className="select"
              value={sort}
              onChange={(event) => setSort(event.target.value as SortValue)}
            >
              {SORTS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <span className="select-wrap__icon" aria-hidden="true">
              <Icon name="chevronDown" size={14} />
            </span>
          </div>
        </div>

        <div className="library-toolbar__meta">
          <span className="library-toolbar__count">
            {filtering || sort !== 'custom'
              ? `${visible.length} of ${pluralize(media.length, 'item')}`
              : pluralize(media.length, 'item')}
          </span>
          {media.length > 1 && (
            <span className="library-toolbar__hint">
              <Icon name={canReorder ? 'grip' : 'info'} size={14} />
              {canReorder
                ? 'Drag cards or use the arrows to set slideshow order.'
                : 'Switch to Custom order and clear filters to reorder.'}
            </span>
          )}
        </div>
      </section>

      {emptyLibrary ? (
        <section className="card empty-state empty-state--large">
          <span className="empty-state__icon" aria-hidden="true">
            <Icon name="library" size={24} />
          </span>
          <h2 className="empty-state__title">Your library is empty</h2>
          <p className="empty-state__copy">
            Add a JPG, PNG or animated GIF. You&apos;ll preview and validate each file before it is
            saved to the simulator.
          </p>
          <div className="empty-state__actions">
            <button type="button" className="btn btn--primary" onClick={onAddMedia}>
              <Icon name="plus" size={16} />
              Add your first media
            </button>
          </div>
          <ul className="empty-state__specs">
            <li>
              <Icon name="check" size={14} /> JPG, PNG, GIF
            </li>
            <li>
              <Icon name="check" size={14} /> Up to 512 KB per file
            </li>
            <li>
              <Icon name="check" size={14} /> 24 items · 2.0 MB simulated storage
            </li>
          </ul>
        </section>
      ) : emptyResults ? (
        <section className="card empty-state empty-state--large">
          <span className="empty-state__icon" aria-hidden="true">
            <Icon name="search" size={22} />
          </span>
          <h2 className="empty-state__title">No media matches</h2>
          <p className="empty-state__copy">Try a different search or format filter.</p>
          <div className="empty-state__actions">
            <button type="button" className="btn btn--secondary" onClick={clearFilters}>
              Clear search and filters
            </button>
          </div>
        </section>
      ) : (
        <div className="media-grid" data-testid="media-grid">
          {visible.map((item, index) => (
            <MediaCard
              key={item.id}
              item={item}
              index={index}
              total={visible.length}
              isActive={item.id === snapshot.activeId}
              canReorder={canReorder}
              dragging={draggingId === item.id}
              dragOver={dragOverId === item.id && draggingId !== item.id}
              onShow={() => showMedia(item.id)}
              onEdit={() => navigate('editor', { mediaId: item.id })}
              onRename={() => setRenameTargetId(item.id)}
              onDelete={() => setDeleteTargetId(item.id)}
              onMove={(direction) => moveMedia(item.id, direction)}
              onDragStart={(event) => handleCardDragStart(event, item.id)}
              onDragEnd={() => {
                setDraggingId(null);
                setDragOverId(null);
              }}
              onDragOver={(event) => handleCardDragOver(event, item.id)}
              onDragLeave={() => {
                if (dragOverId === item.id) setDragOverId(null);
              }}
              onDrop={(event) => handleCardDrop(event, item.id)}
            />
          ))}
        </div>
      )}

      {fileDragDepth > 0 && (
        <div className="drop-overlay" aria-hidden="true">
          <span className="drop-overlay__icon">
            <Icon name="upload" size={26} />
          </span>
          <strong>Drop to preview</strong>
          <span>Files are validated before anything is saved.</span>
        </div>
      )}

      <RenameDialog
        open={Boolean(renameTarget)}
        currentName={renameTarget?.name ?? ''}
        onClose={() => setRenameTargetId(null)}
        onSubmit={async (name) => {
          if (!renameTarget) return false;
          const ok = await actions.renameMedia(renameTarget.id, name);
          if (ok) notify(`Renamed to “${name}”.`, 'success');
          return ok;
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `Delete “${deleteTarget.name}”?` : 'Delete media?'}
        description={
          deleteTarget ? (
            <>
              <p>
                This removes the media from the simulator library and deletes its stored copy in this
                browser. This can&apos;t be undone.
              </p>
              {deleteTarget.id === snapshot.activeId && (
                <p>The next item in playback order will be shown on the virtual device.</p>
              )}
            </>
          ) : (
            ''
          )
        }
        confirmLabel="Delete media"
        tone="danger"
        icon="trash"
        busy={deleting}
        onClose={() => {
          if (!deleting) setDeleteTargetId(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
