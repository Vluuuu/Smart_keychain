import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/domain/constants';
import type { PersistedSimulatorState } from '../../src/domain/types';
import {
  IndexedDbSimulatorStore,
  createDefaultSimulatorStore,
} from '../../src/transport/simulator/simulatorStore';

function sampleState(): PersistedSimulatorState {
  return {
    schemaVersion: 1,
    deviceId: 'VLUU-1A2B',
    mediaOrder: ['m1'],
    activeId: 'm1',
    settings: { ...DEFAULT_SETTINGS, brightness: 55 },
    items: [
      {
        id: 'm1',
        name: 'Stored',
        fileName: 'stored.png',
        kind: 'png',
        mimeType: 'image/png',
        size: 4,
        width: 240,
        height: 240,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

// Blob round-tripping through IndexedDB is covered by the Playwright suite in a
// real browser: jsdom's Blob is not structured-cloneable by fake-indexeddb.
describe('IndexedDbSimulatorStore (fake-indexeddb)', () => {
  const store = new IndexedDbSimulatorStore();

  beforeEach(async () => {
    await store.clear();
  });

  it('is selected by default when IndexedDB is available', () => {
    expect(createDefaultSimulatorStore()).toBeInstanceOf(IndexedDbSimulatorStore);
  });

  it('round-trips metadata state and clears it', async () => {
    expect(await store.loadState()).toBeNull();

    const state = sampleState();
    await store.saveState(state);
    expect(await store.loadState()).toEqual(state);

    const updated = { ...state, activeId: null, settings: { ...state.settings, brightness: 70 } };
    await store.saveState(updated);
    expect(await store.loadState()).toEqual(updated);

    await store.clear();
    expect(await store.loadState()).toBeNull();
  });

  it('returns an empty map when no blobs are stored', async () => {
    expect((await store.getBlobs()).size).toBe(0);
    await store.deleteBlob('missing');
    expect((await store.getBlobs()).size).toBe(0);
  });
});
