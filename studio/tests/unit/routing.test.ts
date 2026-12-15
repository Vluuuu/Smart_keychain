import { describe, expect, it } from 'vitest';
import { parseRoute, routeTitle, routeToHash } from '../../src/app/routing';

describe('parseRoute', () => {
  it('parses each top-level route', () => {
    expect(parseRoute('#/overview')).toEqual({ name: 'overview' });
    expect(parseRoute('#/library')).toEqual({ name: 'library' });
    expect(parseRoute('#/settings')).toEqual({ name: 'settings' });
    expect(parseRoute('#/editor')).toEqual({ name: 'editor' });
  });

  it('parses the editor media query', () => {
    expect(parseRoute('#/editor?media=demo-orbit-loop')).toEqual({
      name: 'editor',
      mediaId: 'demo-orbit-loop',
    });
  });

  it('ignores media ids on non-editor routes', () => {
    expect(parseRoute('#/library?media=abc')).toEqual({ name: 'library' });
  });

  it('falls back to overview for empty or unknown hashes', () => {
    expect(parseRoute('')).toEqual({ name: 'overview' });
    expect(parseRoute('#/')).toEqual({ name: 'overview' });
    expect(parseRoute('#/nope')).toEqual({ name: 'overview' });
    expect(parseRoute('#/editor?media=')).toEqual({ name: 'editor' });
  });
});

describe('routeToHash', () => {
  it('round-trips routes', () => {
    expect(routeToHash({ name: 'library' })).toBe('#/library');
    expect(routeToHash({ name: 'editor', mediaId: 'm 1' })).toBe('#/editor?media=m%201');
    expect(parseRoute(routeToHash({ name: 'editor', mediaId: 'm 1' }))).toEqual({
      name: 'editor',
      mediaId: 'm 1',
    });
  });

  it('drops media ids for non-editor routes', () => {
    expect(routeToHash({ name: 'settings', mediaId: 'abc' })).toBe('#/settings');
  });
});

describe('routeTitle', () => {
  it('builds document titles', () => {
    expect(routeTitle({ name: 'overview' })).toBe('Overview · VLUU Studio');
    expect(routeTitle({ name: 'settings' })).toBe('Device Settings · VLUU Studio');
  });
});
