import type { DragEvent } from 'react';
import { kindLabel, mediaShortMeta } from '../domain/format';
import type { MediaItem } from '../domain/types';
import { Icon } from './Icon';
import { MediaThumb } from './MediaThumb';

interface MediaCardProps {
  item: MediaItem;
  index: number;
  total: number;
  isActive: boolean;
  canReorder: boolean;
  dragging: boolean;
  dragOver: boolean;
  onShow: () => void;
  onEdit: () => void;
  onRename: () => void;
  onDelete: () => void;
  onMove: (direction: -1 | 1) => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
}

export function MediaCard({
  item,
  index,
  total,
  isActive,
  canReorder,
  dragging,
  dragOver,
  onShow,
  onEdit,
  onRename,
  onDelete,
  onMove,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: MediaCardProps) {
  const classes = [
    'media-card',
    isActive ? 'is-active' : '',
    dragging ? 'is-dragging' : '',
    dragOver ? 'is-dragover' : '',
    canReorder ? 'is-reorderable' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <article
      className={classes}
      data-testid="media-card"
      data-media-id={item.id}
      data-media-name={item.name}
      draggable={canReorder}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="media-card__visual">
        <button
          type="button"
          className="media-card__show"
          onClick={onShow}
          aria-label={`Show ${item.name} on device`}
          aria-pressed={isActive}
        >
          <MediaThumb item={item} alt="" className="media-card__thumb" loading="lazy" />
          <span className="media-card__overlay" aria-hidden="true">
            <Icon name={isActive ? 'check' : 'eye'} size={15} />
            {isActive ? 'Showing' : 'Show on device'}
          </span>
        </button>

        <span className={`badge badge--kind badge--${item.kind}`}>{kindLabel(item.kind)}</span>
        {isActive && (
          <span className="badge badge--active">
            <span className="status-dot" aria-hidden="true" />
            On device
          </span>
        )}
        {canReorder && (
          <span className="media-card__grip" aria-hidden="true" title="Drag to reorder">
            <Icon name="grip" size={15} />
          </span>
        )}
      </div>

      <div className="media-card__body">
        <h3 className="media-card__name" title={item.name}>
          {item.name}
        </h3>
        <p className="media-card__meta mono">{mediaShortMeta(item)}</p>

        <div className="media-card__actions">
          {canReorder && (
            <>
              <button
                type="button"
                className="icon-btn"
                onClick={() => onMove(-1)}
                disabled={index === 0}
                aria-label={`Move ${item.name} earlier`}
                title="Move earlier"
              >
                <Icon name="chevronLeft" size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => onMove(1)}
                disabled={index === total - 1}
                aria-label={`Move ${item.name} later`}
                title="Move later"
              >
                <Icon name="chevronRight" size={16} />
              </button>
            </>
          )}
          <span className="media-card__spacer" />
          <button
            type="button"
            className="icon-btn"
            onClick={onEdit}
            aria-label={`Edit ${item.name}`}
            title="Edit media"
          >
            <Icon name="editor" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onRename}
            aria-label={`Rename ${item.name}`}
            title="Rename"
          >
            <Icon name="pencil" size={16} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn--danger"
            onClick={onDelete}
            aria-label={`Delete ${item.name}`}
            title="Delete"
          >
            <Icon name="trash" size={16} />
          </button>
        </div>
      </div>
    </article>
  );
}
