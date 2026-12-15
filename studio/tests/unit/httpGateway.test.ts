import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FACTORY_RESET_TOKEN } from '../../src/domain/constants';
import { GatewayError, HttpGateway, resolveTransportSelection } from '../../src/transport';
import { MockVluuDeviceServer } from '../helpers/mockDeviceServer';

const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'fixtures');

function loadFixture(name: string): Uint8Array<ArrayBuffer> {
  const buf = fs.readFileSync(path.join(FIXTURES_DIR, name));
  const out = new Uint8Array(new ArrayBuffer(buf.length));
  out.set(buf);
  return out;
}

describe('resolveTransportSelection', () => {
  it('defaults to simulator for local dev and preview hosts', () => {
    expect(
      resolveTransportSelection({
        buildTransport: undefined,
        hostname: '127.0.0.1',
        origin: 'http://127.0.0.1:5173',
        search: '',
      }),
    ).toEqual({ kind: 'simulator' });
  });

  it('auto-selects device transport on 192.168.4.1 and embedded builds', () => {
    expect(
      resolveTransportSelection({
        buildTransport: undefined,
        hostname: '192.168.4.1',
        origin: 'http://192.168.4.1',
        search: '',
      }),
    ).toEqual({ kind: 'device', deviceUrl: 'http://192.168.4.1' });

    expect(
      resolveTransportSelection({
        buildTransport: 'device',
        hostname: '127.0.0.1',
        origin: 'http://127.0.0.1:8080',
        search: '',
      }),
    ).toEqual({ kind: 'device', deviceUrl: 'http://127.0.0.1:8080' });
  });

  it('respects explicit query overrides for simulator and device mock URL', () => {
    expect(
      resolveTransportSelection({
        buildTransport: 'device',
        hostname: '192.168.4.1',
        origin: 'http://192.168.4.1',
        search: '?transport=simulator',
      }),
    ).toEqual({ kind: 'simulator' });

    expect(
      resolveTransportSelection({
        buildTransport: undefined,
        hostname: '127.0.0.1',
        origin: 'http://127.0.0.1:5173',
        search: '?transport=device&deviceUrl=http%3A%2F%2F127.0.0.1%3A9123',
      }),
    ).toEqual({ kind: 'device', deviceUrl: 'http://127.0.0.1:9123' });
  });
});

describe('HttpGateway against host-side mock device server', () => {
  let mock: MockVluuDeviceServer;
  let gateway: HttpGateway;

  beforeEach(async () => {
    mock = new MockVluuDeviceServer({
      deviceId: 'VLUU-A1B2',
      firmwareVersion: '0.3.0',
      budgetBytes: 250_000,
    });
    const baseUrl = await mock.start();
    gateway = new HttpGateway({ baseUrl, useXhrForUploadProgress: false });
  });

  afterEach(async () => {
    await mock.stop();
  });

  it('connects, reports health, device capabilities, and empty library state', async () => {
    const health = await gateway.checkHealth();
    expect(health.ok).toBe(true);
    expect(gateway.getConnectionStatus()).toBe('connected');

    const snapshot = await gateway.init();
    expect(snapshot.device.transport).toBe('device');
    expect(snapshot.device.id).toBe('VLUU-A1B2');
    expect(snapshot.device.firmwareVersion).toBe('0.3.0');
    expect(snapshot.device.capabilities?.backlightPwmVerified).toBe(false);
    expect(snapshot.device.capabilities?.batteryMonitorVerified).toBe(false);
    expect(snapshot.media).toEqual([]);
    expect(snapshot.activeId).toBeNull();
  });

  it('uploads JPEG/PNG/GIF with progress, selects, renames, reorders, replaces, and deletes', async () => {
    const jpgBuf = loadFixture('photo-small-240.jpg');
    const gifBuf = loadFixture('delta-transparency-240.gif');
    const pngBuf = loadFixture('photo-pixel-96.png');

    await gateway.init();

    const progressEvents: [number, number][] = [];
    let snap = await gateway.addMedia({
      name: 'Small Photo',
      fileName: 'photo-small-240.jpg',
      kind: 'jpeg',
      mimeType: 'image/jpeg',
      width: 240,
      height: 240,
      blob: new Blob([jpgBuf], { type: 'image/jpeg' }),
      onProgress: (loaded, total) => progressEvents.push([loaded, total]),
    });

    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(progressEvents.at(-1)).toEqual([jpgBuf.length, jpgBuf.length]);
    expect(snap.media).toHaveLength(1);
    expect(snap.activeId).toBe(snap.media[0]!.id);
    const firstId = snap.media[0]!.id;

    snap = await gateway.addMedia({
      name: 'Delta Loop',
      fileName: 'delta-transparency-240.gif',
      kind: 'gif',
      mimeType: 'image/gif',
      width: 240,
      height: 240,
      blob: new Blob([gifBuf], { type: 'image/gif' }),
      gif: { frameCount: 12, durationMs: 960, loopCount: 0 },
    });
    expect(snap.media).toHaveLength(2);
    const secondId = snap.media[1]!.id;
    expect(snap.media[1]!.gif?.frameCount).toBe(12);
    // New item does not steal activeId.
    expect(snap.activeId).toBe(firstId);

    // Rename & verify blob cache avoids refetching unchanged content.
    const fetchesBeforeRename = mock.requestLog.filter((r) => r.url.includes('/content')).length;
    snap = await gateway.renameMedia(firstId, 'Renamed Photo');
    expect(snap.media[0]!.name).toBe('Renamed Photo');
    const fetchesAfterRename = mock.requestLog.filter((r) => r.url.includes('/content')).length;
    expect(fetchesAfterRename).toBe(fetchesBeforeRename + 1); // Only updated item refreshed.

    // Reorder
    snap = await gateway.reorderMedia([secondId, firstId]);
    expect(snap.media.map((m) => m.id)).toEqual([secondId, firstId]);

    // Select active
    snap = await gateway.setActiveMedia(secondId);
    expect(snap.activeId).toBe(secondId);

    // Atomic replace
    snap = await gateway.replaceMedia(firstId, {
      kind: 'png',
      mimeType: 'image/png',
      width: 96,
      height: 96,
      blob: new Blob([pngBuf], { type: 'image/png' }),
    });
    const replaced = snap.media.find((m) => m.id === firstId)!;
    expect(replaced.kind).toBe('png');
    expect(replaced.width).toBe(96);
    expect(replaced.size).toBe(pngBuf.length);

    // Playback control
    snap = await gateway.controlPlayback('pause');
    expect(snap.playback?.paused).toBe(true);
    snap = await gateway.controlPlayback('next');
    expect(snap.activeId).toBe(firstId);
    snap = await gateway.controlPlayback('sleep');
    expect(snap.playback?.asleep).toBe(true);
    snap = await gateway.controlPlayback('wake');
    expect(snap.playback?.asleep).toBe(false);

    // Settings update
    snap = await gateway.updateSettings({
      brightness: 60,
      sleepTimeoutSec: 30,
      slideshowEnabled: true,
      slideshowIntervalSec: 10,
    });
    expect(snap.settings).toEqual({
      brightness: 60,
      sleepTimeoutSec: 30,
      slideshowEnabled: true,
      slideshowIntervalSec: 10,
    });

    // Delete active selects predecessor/successor
    snap = await gateway.deleteMedia(firstId);
    expect(snap.media.map((m) => m.id)).toEqual([secondId]);
    expect(snap.activeId).toBe(secondId);
    // Slideshow automatically disabled when <2 items
    expect(snap.settings.slideshowEnabled).toBe(false);
  });

  it('maps API contract error codes, enforces quota, and retries safe GET once on 503', async () => {
    mock.faults.failNextGet503Count = 1;
    const snap = await gateway.init();
    expect(snap.media).toEqual([]);

    // Corrupt GIF rejected as invalid_media -> GatewayError('invalid')
    await expect(
      gateway.addMedia({
        name: 'Bad GIF',
        fileName: 'corrupt.gif',
        kind: 'gif',
        mimeType: 'image/gif',
        width: 240,
        height: 240,
        blob: new Blob([loadFixture('corrupt.gif')], { type: 'image/gif' }),
      }),
    ).rejects.toMatchObject({ code: 'invalid' });

    // Quota exceeded -> GatewayError('quota')
    const bigGif = loadFixture('high-frame-count.gif'); // ~232 KiB
    await gateway.addMedia({
      name: 'First Big',
      fileName: 'big1.gif',
      kind: 'gif',
      mimeType: 'image/gif',
      width: 240,
      height: 240,
      blob: new Blob([bigGif], { type: 'image/gif' }),
    });
    await expect(
      gateway.addMedia({
        name: 'Second Big',
        fileName: 'big2.gif',
        kind: 'gif',
        mimeType: 'image/gif',
        width: 240,
        height: 240,
        blob: new Blob([bigGif], { type: 'image/gif' }),
      }),
    ).rejects.toMatchObject({ code: 'quota' });

    // Busy lock -> GatewayError('busy')
    mock.faults.forceBusy = true;
    await expect(
      gateway.addMedia({
        name: 'Busy Test',
        fileName: 'photo.jpg',
        kind: 'jpeg',
        mimeType: 'image/jpeg',
        width: 240,
        height: 240,
        blob: new Blob([loadFixture('photo-small-240.jpg')], { type: 'image/jpeg' }),
      }),
    ).rejects.toMatchObject({ code: 'busy' });
    mock.faults.forceBusy = false;

    // Invalid settings -> GatewayError('invalid')
    await expect(gateway.updateSettings({ brightness: 5 })).rejects.toMatchObject({ code: 'invalid' });

    // Simulator reset unsupported on device API
    await expect(gateway.reset()).rejects.toMatchObject({ code: 'unsupported' });

    // Factory reset requires exact confirmation token
    await expect(gateway.factoryReset('WRONG-TOKEN')).rejects.toMatchObject({ code: 'invalid' });
    const afterReset = await gateway.factoryReset(FACTORY_RESET_TOKEN);
    expect(afterReset.media).toEqual([]);
    expect(afterReset.activeId).toBeNull();
  });

  it('blocks cross-origin API requests with 403 forbidden and reports disconnected state', async () => {
    const crossOriginResp = await fetch(`${mock.url}/api/v1/settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://evil.example',
      },
      body: JSON.stringify({ brightness: 50 }),
    });
    expect(crossOriginResp.status).toBe(403);
    const body = (await crossOriginResp.json()) as { error: { code: string } };
    expect(body.error.code).toBe('forbidden');

    await mock.stop();
    await expect(gateway.checkHealth()).rejects.toBeInstanceOf(GatewayError);
    expect(gateway.getConnectionStatus()).toBe('disconnected');
  });
});
