import '@testing-library/jest-dom/vitest';
import 'fake-indexeddb/auto';
import { vi } from 'vitest';

// jsdom does not implement object URLs. Components and staging code feature-detect
// them, but the UI tests render thumbnails that expect a usable URL.
if (typeof URL.createObjectURL !== 'function') {
  let counter = 0;
  URL.createObjectURL = () => {
    counter += 1;
    return `blob:vluu-test/${counter}`;
  };
  URL.revokeObjectURL = () => undefined;
}

// jsdom does not implement matchMedia; useMediaQuery falls back gracefully when
// it is missing, but tests that need a specific breakpoint can override this.
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  });
}

if (typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = vi.fn();
}
