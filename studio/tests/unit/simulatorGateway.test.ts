import { describe, expect, it, vi } from 'vitest';
import { MIME_BY_KIND } from '../../src/domain/constants';
import type {
  DeviceSettings,
  NewMediaInput,
  PersistedSimulatorState,
  ReplaceMediaInput,
  StudioSnapshot,
} from '../../src/domain/types';
import type { SeedAsset } from '../../src/transport/simulator/demoMedia';
import { SimulatorGateway } from '../../src/transport/simulator/simulatorGateway';
import { MemorySimulatorStore } from '../../src/transport/simulator/simulatorStore';

const NOW = 1_700_000_000_000;

function blobOf(size: number, fill = 1): Blob {
  return new Blob([new Uint8Array(size).fill(fill)], { type: 'application/octet-stream' });
}

function pngSeed(id: string, name: string, size = 100): SeedAsset {
  return {
    id,
    name,
    fileName: `${id}.png`,
    kind: 'png',
    mimeType: MIME_BY_KIND.png,
    width: 240,
    height: 240,
    blob: blobOf(size, 2),
  };
}

function jpegSeed(id: string, name: string, size = 200): SeedAsset {
  return {
    id,
    name,
    fileName: `${id}.jpg`,
    kind: 'jpeg',
    mimeType: MIME_BY_KIND.jpeg,
    width: 240,
    height: 240,
    blob: blobOf(size, 3),
  };
}

function gifSeed(id: string, name: string, size = 300): SeedAsset {
  return {
    id,
    name,
    fileName: `${id}.gif`,
    kind: 'gif',
    mimeType: MIME_BY_KIND.gif,
    width: 240,
    height: 240,
    blob: blobOf(size, 4),
    gif: { frameCount: 8, durationMs: 640, loopCount: 0 },
  };
}

function threeSeeds(): SeedAsset[] {
  return [pngSeed('seed-a', 'Alpha'), jpegSeed('seed-b', 'Bravo'), gifSeed('seed-c', 'Charlie')];
}

function pngInput(overrides: Partial<NewMediaInput> = {}): NewMediaInput {
  return {
    name: 'Uploaded',
    fileName: 'uploaded.png',
    kind: 'png',
    mimeType: MIME_BY_KIND.png,
    width: 240,
    height: 240,
    blob: blobOf(256, 9),
    ...overrides,
  };
}

function replaceInput(overrides: Partial<ReplaceMediaInput> = {}): ReplaceMediaInput {
  return {
    kind: 'jpeg',
    mimeType: MIME_BY_KIND.jpeg,
    width: 240,
    height: 240,
    blob: blobOf(128, 7),
    ...overrides,
  };
}

function counterIds(prefix = 'm_test'): () => string {
  let value = 0;
  return () => {
    value += 1;
    return `${prefix}_${value}`;
  };
}

interface HarnessOptions {
  seeds?: SeedAsset[] | (() => Promise<SeedAsset[]>);
  store?: MemorySimulatorStore;
  storageBudgetBytes?: number;
  idFactory?: () => string;
}

function createGateway(options: HarnessOptions = {}): {
  gateway: SimulatorGateway;
  store: MemorySimulatorStore;
} {
  const store = options.store ?? new MemorySimulatorStore();
  const seeds = options.seeds ?? threeSeeds();
  const seedLoader =
    typeof seeds === 'function' ? seeds : () => Promise.resolve(seeds);
  const gateway = new SimulatorGateway({
    store,
    seedLoader,
    storageBudgetBytes: options.storageBudgetBytes,
    now: () => NOW,
    idFactory: options.idFactory ?? counterIds(),
    deviceIdFactory: () => 'VLUU-AB12',
  });
  return { gateway, store };
}

class FlakyStore extends MemorySimulatorStore {
  failNextSave = false;
  saveCalls = 0;

  override async saveState(state: PersistedSimulatorState): Promise<void> {
    this.saveCalls += 1;
    if (this.failNextSave) {
      this.failNextSave = false;
      throw new Error('Simulated storage failure');
    }
    await super.saveState(state);
  }
}

describe('SimulatorGateway bootstrap', () => {
  it('seeds demo assets in order and selects the first item', async () => {
    const { gateway } = createGateway();
    const snapshot = await gateway.init();

    expect(snapshot.media.map((item) => item.id)).toEqual(['seed-a', 'seed-b', 'seed-c']);
    expect(snapshot.media.map((item) => item.name)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(snapshot.activeId).toBe('seed-a');
    expect(snapshot.revision).toBe(0);
    expect(snapshot.device).toMatchObject({
      id: 'VLUU-AB12',
      ssid: 'VLUU-AB12',
      targetAddress: '192.168.4.1',
      transport: 'simulator',
      display: { width: 240, height: 240 },
      storage: { totalBytes: 2 * 1024 * 1024, usedBytes: 600, maxItems: 24 },
    });
    expect(snapshot.settings).toEqual({
      brightness: 85,
      sleepTimeoutSec: 60,
      slideshowEnabled: false,
      slideshowIntervalSec: 5,
    });
    expect(snapshot.media[2]?.gif).toEqual({ frameCount: 8, durationMs: 640, loopCount: 0 });
    expect(snapshot.media[0]?.createdAt).toBe(NOW);
    expect(snapshot.media[1]?.createdAt).toBe(NOW - 3_600_000);
  });

  it('is idempotent on repeated init calls', async () => {
    const loader = vi.fn(() => Promise.resolve(threeSeeds()));
    const { gateway } = createGateway({ seeds: loader });
    const first = await gateway.init();
    const second = await gateway.init();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it('starts with an empty library when the seed loader fails', async () => {
    const { gateway } = createGateway({
      seeds: () => Promise.reject(new Error('network down')),
    });
    const snapshot = await gateway.init();
    expect(snapshot.media).toEqual([]);
    expect(snapshot.activeId).toBeNull();
    expect(snapshot.device.storage.usedBytes).toBe(0);
  });

  it('skips seed assets that exceed limits', async () => {
    const { gateway } = createGateway({
      seeds: [
        pngSeed('too-big', 'Too big', 512 * 1024 + 1),
        { ...pngSeed('wrong-kind', 'Wrong'), kind: 'gif' as const, gif: undefined },
        pngSeed('good', 'Good', 64),
      ],
    });
    const snapshot = await gateway.init();
    expect(snapshot.media.map((item) => item.id)).toEqual(['good']);
  });

  it('reports unavailable before initialisation when read directly', () => {
    const { gateway } = createGateway();
    let error: unknown;
    try {
      gateway.getSnapshot();
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: 'unavailable' });
  });
});

describe('SimulatorGateway media mutations', () => {
  it('adds media, appends it to the order and emits a snapshot', async () => {
    const { gateway } = createGateway();
    await gateway.init();
    const listener = vi.fn();
    const unsubscribe = gateway.subscribe(listener);

    const next = await gateway.addMedia(pngInput({ name: '  New   Shot  ', fileName: 'shot.png' }));
    expect(next.media).toHaveLength(4);
    expect(next.media[3]).toMatchObject({
      name: 'New Shot',
      fileName: 'shot.png',
      kind: 'png',
      mimeType: 'image/png',
      size: 256,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(next.revision).toBe(1);
    expect(next.activeId).toBe('seed-a');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    await gateway.addMedia(pngInput());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('selects the first added item when the library was empty', async () => {
    const { gateway } = createGateway({ seeds: [] });
    await gateway.init();
    const next = await gateway.addMedia(pngInput());
    expect(next.activeId).toBe(next.media[0]?.id);
  });

  it('rejects invalid payloads', async () => {
    const { gateway } = createGateway({ seeds: [] });
    await gateway.init();

    await expect(gateway.addMedia(pngInput({ blob: blobOf(0) }))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(gateway.addMedia(pngInput({ blob: blobOf(512 * 1024 + 1) }))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(gateway.addMedia(pngInput({ width: 0 }))).rejects.toMatchObject({ code: 'invalid' });
    await expect(gateway.addMedia(pngInput({ width: 5000 }))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      gateway.addMedia(pngInput({ kind: 'gif', mimeType: MIME_BY_KIND.gif, gif: undefined })),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('accepts a GIF with structural metadata', async () => {
    const { gateway } = createGateway({ seeds: [] });
    await gateway.init();
    const next = await gateway.addMedia(
      pngInput({
        kind: 'gif',
        mimeType: MIME_BY_KIND.gif,
        fileName: 'loop.gif',
        gif: { frameCount: 4, durationMs: 400, loopCount: null },
      }),
    );
    expect(next.media[0]?.gif).toEqual({ frameCount: 4, durationMs: 400, loopCount: null });
  });

  it('enforces the storage budget', async () => {
    const { gateway } = createGateway({ seeds: [], storageBudgetBytes: 1000 });
    await gateway.init();
    await gateway.addMedia(pngInput({ blob: blobOf(600) }));
    await expect(gateway.addMedia(pngInput({ blob: blobOf(500) }))).rejects.toMatchObject({
      code: 'quota',
    });
    const ok = await gateway.addMedia(pngInput({ blob: blobOf(400) }));
    expect(ok.device.storage.usedBytes).toBe(1000);
  });

  it('enforces the library item limit', async () => {
    const { gateway } = createGateway({ seeds: [], idFactory: counterIds('m_fill') });
    await gateway.init();
    for (let index = 0; index < 24; index += 1) {
      await gateway.addMedia(pngInput({ blob: blobOf(16) }));
    }
    const full = gateway.getSnapshot();
    expect(full.media).toHaveLength(24);
    await expect(gateway.addMedia(pngInput({ blob: blobOf(16) }))).rejects.toMatchObject({
      code: 'library_full',
    });
  });

  it('renames media with trimming and validation', async () => {
    const { gateway } = createGateway();
    await gateway.init();

    const renamed = await gateway.renameMedia('seed-a', '  Renamed   Item ');
    expect(renamed.media[0]?.name).toBe('Renamed Item');
    expect(renamed.media[0]?.updatedAt).toBe(NOW);
    expect(renamed.revision).toBe(1);

    const unchanged = await gateway.renameMedia('seed-a', 'Renamed Item');
    expect(unchanged.revision).toBe(1);

    await expect(gateway.renameMedia('seed-a', '   ')).rejects.toMatchObject({ code: 'invalid' });
    await expect(gateway.renameMedia('seed-a', 'x'.repeat(41))).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(gateway.renameMedia('missing', 'Name')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('replaces media content while keeping identity and name', async () => {
    const { gateway, store } = createGateway();
    await gateway.init();

    const next = await gateway.replaceMedia('seed-a', replaceInput());
    const item = next.media[0];
    expect(item).toMatchObject({
      id: 'seed-a',
      name: 'Alpha',
      kind: 'jpeg',
      mimeType: 'image/jpeg',
      size: 128,
      updatedAt: NOW,
    });
    expect(item?.gif).toBeUndefined();
    expect((await store.getBlobs()).get('seed-a')?.size).toBe(128);
    await expect(gateway.replaceMedia('missing', replaceInput())).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('rejects a replacement that does not fit the remaining budget', async () => {
    const { gateway } = createGateway({ seeds: [], storageBudgetBytes: 1000 });
    await gateway.init();
    await gateway.addMedia(pngInput({ blob: blobOf(600) }));
    const added = await gateway.addMedia(pngInput({ blob: blobOf(300) }));
    const id = added.media[0]?.id ?? '';
    // 900 bytes are used; replacing the 600-byte item leaves 400 bytes of room,
    // so a 500-byte copy fits while an 800-byte copy does not.
    const ok = await gateway.replaceMedia(id, replaceInput({ blob: blobOf(500) }));
    expect(ok.media[0]?.size).toBe(500);
    await expect(gateway.replaceMedia(id, replaceInput({ blob: blobOf(800) }))).rejects.toMatchObject({
      code: 'quota',
    });
    // Replacing the other 300-byte item has 500 bytes of room available.
    const secondId = added.media[1]?.id ?? '';
    const second = await gateway.replaceMedia(secondId, replaceInput({ blob: blobOf(400) }));
    expect(second.media[1]?.size).toBe(400);
  });

  it('deletes media, selects a neighbour and removes the blob', async () => {
    const { gateway, store } = createGateway();
    await gateway.init();
    await gateway.setActiveMedia('seed-b');

    const next = await gateway.deleteMedia('seed-b');
    expect(next.media.map((item) => item.id)).toEqual(['seed-a', 'seed-c']);
    expect(next.activeId).toBe('seed-c');
    expect(next.device.storage.usedBytes).toBe(400);
    expect((await store.getBlobs()).has('seed-b')).toBe(false);

    const afterLast = await gateway.deleteMedia('seed-c');
    expect(afterLast.activeId).toBe('seed-a');
    await expect(gateway.deleteMedia('seed-b')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('turns the slideshow off when fewer than two items remain', async () => {
    const { gateway } = createGateway({ seeds: [pngSeed('one', 'One'), jpegSeed('two', 'Two')] });
    await gateway.init();
    await gateway.updateSettings({ slideshowEnabled: true });
    const next = await gateway.deleteMedia('two');
    expect(next.settings.slideshowEnabled).toBe(false);
  });

  it('reorders only complete permutations', async () => {
    const { gateway } = createGateway();
    await gateway.init();

    const reordered = await gateway.reorderMedia(['seed-c', 'seed-a', 'seed-b']);
    expect(reordered.media.map((item) => item.id)).toEqual(['seed-c', 'seed-a', 'seed-b']);
    expect(reordered.revision).toBe(1);

    const same = await gateway.reorderMedia(['seed-c', 'seed-a', 'seed-b']);
    expect(same.revision).toBe(1);

    await expect(gateway.reorderMedia(['seed-a', 'seed-b'])).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      gateway.reorderMedia(['seed-a', 'seed-a', 'seed-b']),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      gateway.reorderMedia(['seed-a', 'seed-b', 'unknown']),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('sets the active item and validates the target', async () => {
    const { gateway } = createGateway();
    await gateway.init();

    const next = await gateway.setActiveMedia('seed-c');
    expect(next.activeId).toBe('seed-c');
    expect(next.revision).toBe(1);

    const same = await gateway.setActiveMedia('seed-c');
    expect(same.revision).toBe(1);

    await expect(gateway.setActiveMedia('missing')).rejects.toMatchObject({ code: 'not_found' });
    await expect(gateway.setActiveMedia(null)).rejects.toMatchObject({ code: 'invalid' });
  });

  it('allows clearing the active item only when the library is empty', async () => {
    const { gateway } = createGateway({ seeds: [] });
    const initial = await gateway.init();
    expect(initial.activeId).toBeNull();
    const next = await gateway.setActiveMedia(null);
    expect(next.activeId).toBeNull();
    expect(next.revision).toBe(0);
  });
});

describe('SimulatorGateway settings', () => {
  it('updates valid settings and bumps the revision', async () => {
    const { gateway } = createGateway();
    await gateway.init();

    const next = await gateway.updateSettings({
      brightness: 40,
      sleepTimeoutSec: 15,
      slideshowIntervalSec: 10,
    });
    expect(next.settings).toEqual({
      brightness: 40,
      sleepTimeoutSec: 15,
      slideshowEnabled: false,
      slideshowIntervalSec: 10,
    });
    expect(next.revision).toBe(1);

    const unchanged = await gateway.updateSettings({ brightness: 40 });
    expect(unchanged.revision).toBe(1);
  });

  it('rejects out-of-range, unknown and empty patches', async () => {
    const { gateway } = createGateway();
    await gateway.init();

    await expect(gateway.updateSettings({ brightness: 19 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(gateway.updateSettings({ brightness: 101 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(gateway.updateSettings({ brightness: 50.5 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      gateway.updateSettings({ sleepTimeoutSec: 45 as DeviceSettings['sleepTimeoutSec'] }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      gateway.updateSettings({ slideshowIntervalSec: 7 as DeviceSettings['slideshowIntervalSec'] }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      gateway.updateSettings({ volume: 5 } as unknown as Partial<DeviceSettings>),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(gateway.updateSettings({})).rejects.toMatchObject({ code: 'invalid' });
  });

  it('requires at least two items before enabling the slideshow', async () => {
    const { gateway } = createGateway({ seeds: [pngSeed('only', 'Only')] });
    await gateway.init();
    await expect(gateway.updateSettings({ slideshowEnabled: true })).rejects.toMatchObject({
      code: 'invalid',
    });
    await gateway.addMedia(pngInput());
    const next = await gateway.updateSettings({ slideshowEnabled: true });
    expect(next.settings.slideshowEnabled).toBe(true);
  });
});

describe('SimulatorGateway persistence', () => {
  it('restores media, order, active item and settings from the store', async () => {
    const store = new MemorySimulatorStore();
    const first = createGateway({ store });
    await first.gateway.init();
    await first.gateway.addMedia(pngInput({ name: 'Persisted' }));
    await first.gateway.setActiveMedia('seed-c');
    await first.gateway.reorderMedia(['seed-c', 'seed-a', 'seed-b', 'm_test_1']);
    await first.gateway.updateSettings({ brightness: 33, sleepTimeoutSec: 0, slideshowEnabled: true });

    const second = createGateway({ store, seeds: [] });
    const restored = await second.gateway.init();
    expect(restored.media.map((item) => item.id)).toEqual(['seed-c', 'seed-a', 'seed-b', 'm_test_1']);
    expect(restored.media[3]?.name).toBe('Persisted');
    expect(restored.media[0]?.blob.size).toBe(300);
    expect(restored.activeId).toBe('seed-c');
    expect(restored.settings).toEqual({
      brightness: 33,
      sleepTimeoutSec: 0,
      slideshowEnabled: true,
      slideshowIntervalSec: 5,
    });
    expect(restored.device.id).toBe('VLUU-AB12');
  });

  it('drops items whose blob is missing and reconciles active item and settings', async () => {
    const store = new MemorySimulatorStore();
    const first = createGateway({ store });
    await first.gateway.init();
    await first.gateway.setActiveMedia('seed-b');
    await first.gateway.updateSettings({ slideshowEnabled: true });

    const persisted = await store.loadState();
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    // Simulate a partially cleared blob store: only seed-a survives.
    await store.deleteBlob('seed-b');
    await store.deleteBlob('seed-c');
    persisted.activeId = 'seed-b';
    await store.saveState(persisted);

    const second = createGateway({ store, seeds: [] });
    const restored = await second.gateway.init();
    expect(restored.media.map((item) => item.id)).toEqual(['seed-a']);
    expect(restored.activeId).toBe('seed-a');
    expect(restored.settings.slideshowEnabled).toBe(false);

    const repaired = await store.loadState();
    expect(repaired?.items.map((item) => item.id)).toEqual(['seed-a']);
    expect(repaired?.settings.slideshowEnabled).toBe(false);
  });

  it('normalizes stale slideshow state when fewer than two items remain', async () => {
    const store = new MemorySimulatorStore();
    const first = createGateway({ store });
    await first.gateway.init();
    await first.gateway.updateSettings({ slideshowEnabled: true });

    const persisted = await store.loadState();
    if (!persisted) throw new Error('Expected persisted state.');
    await store.saveState({
      ...persisted,
      mediaOrder: ['seed-a'],
      items: persisted.items.slice(0, 1),
      settings: { ...persisted.settings, slideshowEnabled: true, brightness: 999 },
    });

    const second = createGateway({ store, seeds: [] });
    const restored = await second.gateway.init();
    expect(restored.media).toHaveLength(1);
    expect(restored.settings.slideshowEnabled).toBe(false);
    expect(restored.settings.brightness).toBe(85);
  });

  it('re-seeds when the persisted schema version is unsupported', async () => {
    const store = new MemorySimulatorStore();
    const first = createGateway({ store });
    await first.gateway.init();
    const persisted = await store.loadState();
    if (!persisted) throw new Error('Expected persisted state.');
    await store.saveState({ ...persisted, schemaVersion: 2 } as unknown as PersistedSimulatorState);

    const second = createGateway({ store });
    const snapshot = await second.gateway.init();
    expect(snapshot.media.map((item) => item.id)).toEqual(['seed-a', 'seed-b', 'seed-c']);
    expect(snapshot.activeId).toBe('seed-a');
  });

  it('rolls back an add when saving state fails and deletes the new blob', async () => {
    const store = new FlakyStore();
    const { gateway } = createGateway({ store });
    const before = await gateway.init();
    const emissions: StudioSnapshot[] = [];
    gateway.subscribe((snapshot) => emissions.push(snapshot));

    store.failNextSave = true;
    await expect(gateway.addMedia(pngInput())).rejects.toMatchObject({ code: 'storage' });

    const after = gateway.getSnapshot();
    expect(after.media).toHaveLength(before.media.length);
    expect(after.revision).toBe(0);
    expect(emissions).toHaveLength(2);
    expect(emissions[0]?.media).toHaveLength(4);
    expect(emissions[1]?.media).toHaveLength(3);
    const blobs = await store.getBlobs();
    expect(blobs.size).toBe(3);
    expect(blobs.has('m_test_1')).toBe(false);
  });

  it('rolls back settings when saving state fails', async () => {
    const store = new FlakyStore();
    const { gateway } = createGateway({ store });
    await gateway.init();
    store.failNextSave = true;
    await expect(gateway.updateSettings({ brightness: 30 })).rejects.toMatchObject({ code: 'storage' });
    expect(gateway.getSnapshot().settings.brightness).toBe(85);
  });

  it('restores the previous blob when a replacement fails to save', async () => {
    const store = new FlakyStore();
    const { gateway } = createGateway({ store });
    const before = await gateway.init();
    const original = before.media[0]?.blob;
    expect(original).toBeDefined();

    store.failNextSave = true;
    await expect(gateway.replaceMedia('seed-a', replaceInput())).rejects.toMatchObject({
      code: 'storage',
    });

    const after = gateway.getSnapshot();
    expect(after.media[0]?.kind).toBe('png');
    expect(after.media[0]?.size).toBe(100);
    const restoredBlob = (await store.getBlobs()).get('seed-a');
    expect(restoredBlob?.size).toBe(original?.size);
  });

  it('reports a storage error when the store cannot be opened', async () => {
    const store = new MemorySimulatorStore();
    store.loadState = () => Promise.reject(new Error('IndexedDB blocked'));
    const { gateway } = createGateway({ store });
    await expect(gateway.init()).rejects.toMatchObject({ code: 'storage' });
    // A retry after the store recovers should succeed.
    store.loadState = MemorySimulatorStore.prototype.loadState.bind(store);
    const snapshot = await gateway.init();
    expect(snapshot.media).toHaveLength(3);
  });

  it('serialises concurrent mutations without losing updates', async () => {
    const { gateway } = createGateway({ seeds: [] });
    await gateway.init();
    await Promise.all([
      gateway.addMedia(pngInput({ name: 'One' })),
      gateway.addMedia(pngInput({ name: 'Two' })),
      gateway.addMedia(pngInput({ name: 'Three' })),
    ]);
    const snapshot = gateway.getSnapshot();
    expect(snapshot.media.map((item) => item.name)).toEqual(['One', 'Two', 'Three']);
    expect(snapshot.revision).toBe(3);
    expect(new Set(snapshot.media.map((item) => item.id)).size).toBe(3);
  });
});

describe('SimulatorGateway reset', () => {
  it('clears storage, reseeds demo media and restores default settings', async () => {
    const store = new MemorySimulatorStore();
    const { gateway } = createGateway({ store });
    await gateway.init();
    await gateway.addMedia(pngInput());
    await gateway.updateSettings({ brightness: 25, sleepTimeoutSec: 0 });
    await gateway.setActiveMedia('seed-c');

    const reset = await gateway.reset();
    expect(reset.media.map((item) => item.id)).toEqual(['seed-a', 'seed-b', 'seed-c']);
    expect(reset.activeId).toBe('seed-a');
    expect(reset.settings).toEqual({
      brightness: 85,
      sleepTimeoutSec: 60,
      slideshowEnabled: false,
      slideshowIntervalSec: 5,
    });
    expect(reset.device.storage.usedBytes).toBe(600);
    expect(reset.device.id).toBe('VLUU-AB12');
    expect((await store.getBlobs()).size).toBe(3);
  });

  it('keeps the library empty when reseeding yields nothing', async () => {
    let calls = 0;
    const { gateway } = createGateway({
      seeds: () => {
        calls += 1;
        return Promise.resolve(calls === 1 ? threeSeeds() : []);
      },
    });
    await gateway.init();
    const reset = await gateway.reset();
    expect(reset.media).toEqual([]);
    expect(reset.activeId).toBeNull();
  });
});
