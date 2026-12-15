import { useCallback, useEffect, useState } from 'react';
import type { RouteName } from '../domain/types';

export interface AppRoute {
  name: RouteName;
  mediaId?: string;
}

export interface RouteMeta {
  name: RouteName;
  label: string;
  hash: string;
  title: string;
}

export const ROUTE_META: readonly RouteMeta[] = [
  { name: 'overview', label: 'Overview', hash: '#/overview', title: 'Overview' },
  { name: 'library', label: 'Media Library', hash: '#/library', title: 'Media Library' },
  { name: 'editor', label: 'Media Editor', hash: '#/editor', title: 'Media Editor' },
  { name: 'settings', label: 'Device Settings', hash: '#/settings', title: 'Device Settings' },
];

const ROUTE_NAMES: readonly RouteName[] = ROUTE_META.map((route) => route.name);

export function parseRoute(hash: string): AppRoute {
  const raw = hash.replace(/^#\/?/, '');
  const [pathPart = '', queryPart = ''] = raw.split('?');
  const name = (ROUTE_NAMES as readonly string[]).includes(pathPart)
    ? (pathPart as RouteName)
    : 'overview';

  if (name !== 'editor') return { name };

  const mediaId = new URLSearchParams(queryPart).get('media');
  return mediaId ? { name, mediaId } : { name };
}

export function routeToHash(route: AppRoute): string {
  if (route.name === 'editor' && route.mediaId) {
    return `#/editor?media=${encodeURIComponent(route.mediaId)}`;
  }
  return `#/${route.name}`;
}

export function routeTitle(route: AppRoute): string {
  const meta = ROUTE_META.find((item) => item.name === route.name);
  return `${meta?.title ?? 'Overview'} · VLUU Studio`;
}

export interface NavigateOptions {
  mediaId?: string;
  replace?: boolean;
}

export function useHashRoute(): {
  route: AppRoute;
  navigate: (name: RouteName, options?: NavigateOptions) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.hash));

  useEffect(() => {
    const onHashChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((name: RouteName, options?: NavigateOptions) => {
    const nextRoute: AppRoute = options?.mediaId ? { name, mediaId: options.mediaId } : { name };
    const nextHash = routeToHash(nextRoute);
    if (window.location.hash === nextHash) {
      setRoute(parseRoute(nextHash));
      return;
    }
    if (options?.replace) {
      window.history.replaceState(null, '', nextHash);
      setRoute(parseRoute(nextHash));
    } else {
      window.location.hash = nextHash;
    }
  }, []);

  return { route, navigate };
}
