import type { MediaItem } from '../domain/types';
import { Icon } from './Icon';
import { useObjectUrl } from './useObjectUrl';

interface DeviceMockupProps {
  active: MediaItem | null;
  asleep: boolean;
  brightness: number;
  onWake: () => void;
  onPrev: () => void;
  onNext: () => void;
}

/**
 * Visual model of the VLUU enclosure: graphite PETG body, square 240×240
 * display, lanyard tab, two side keys and the chalk cat-ear head.
 * Purely a simulator representation — not a mechanical drawing.
 */
export function DeviceMockup({ active, asleep, brightness, onWake, onPrev, onNext }: DeviceMockupProps) {
  const mediaUrl = useObjectUrl(active?.blob ?? null);
  const showMedia = Boolean(active && mediaUrl && !asleep);
  const brightnessFilter = `brightness(${Math.max(0, Math.min(1, brightness / 100))})`;

  return (
    <div className="device" data-testid="device-mockup" data-asleep={asleep ? 'true' : 'false'}>
      <div className="device__accessory" aria-hidden="true">
        <svg viewBox="0 0 220 86" fill="none">
          <path
            d="M27 82C10 60 10 29 25.5 6.5c1.3-2 4-2.3 5.8-.7C50 21 69 37 84 54v28H27Z"
            fill="#E9E4D8"
          />
          <path
            d="M193 82c17-22 17-53 1.5-75.5-1.3-2-4-2.3-5.8-.7C170 21 151 37 136 54v28h57Z"
            fill="#E9E4D8"
          />
          <rect x="22" y="48" width="176" height="42" rx="21" fill="#E9E4D8" />
          <path d="M36 61c-10-17-10-35-3-46 11 9 22 21 31 35H36Z" fill="#D7FF63" />
          <path d="M184 61c10-17 10-35 3-46-11 9-22 21-31 35h28Z" fill="#D7FF63" />
          <path
            d="M31 14C21 30 20 49 27 65M189 14c10 16 11 35 4 51"
            stroke="#FFFFFF"
            strokeOpacity="0.55"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path d="M28 53h164" stroke="#C8C1B2" strokeOpacity="0.65" strokeWidth="1.4" />
        </svg>
      </div>

      <div className="device__lanyard" aria-hidden="true" />

      <div className="device__body">
        <div className="device__bezel">
          <div className="device__screen">
            {showMedia && active && mediaUrl ? (
              <img
                key={active.id + active.updatedAt}
                className="device__media"
                src={mediaUrl}
                alt={`${active.name} on the virtual 240 by 240 display`}
                style={{ filter: brightnessFilter }}
                draggable={false}
              />
            ) : null}

            {!active && !asleep ? (
              <div className="device__empty" aria-hidden="true">
                <span className="device__empty-mark">VLUU</span>
                <span>No media</span>
              </div>
            ) : null}

            {asleep ? (
              <button type="button" className="device__sleep" onClick={onWake} aria-label="Wake virtual device">
                <Icon name="moon" size={17} />
                <span>Tap to wake</span>
              </button>
            ) : null}

            <span className="device__gloss" aria-hidden="true" />
          </div>

          <div className="device__chin" aria-hidden="true">
            <span className="device__wordmark">VLUU</span>
            <span className={`device__led${asleep ? '' : ' is-on'}`} />
          </div>
        </div>
      </div>

      <button
        type="button"
        className="device__key device__key--prev"
        onClick={onPrev}
        aria-label="Previous media on device"
        title="Previous media (←)"
      >
        <span aria-hidden="true">‹</span>
      </button>
      <button
        type="button"
        className="device__key device__key--next"
        onClick={onNext}
        aria-label="Next media on device"
        title="Next media (→)"
      >
        <span aria-hidden="true">›</span>
      </button>
    </div>
  );
}
