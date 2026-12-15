import type { RouteName } from '../domain/types';
import type { IconName } from './Icon';

export interface NavItem {
  name: RouteName;
  label: string;
  shortLabel: string;
  hash: string;
  icon: IconName;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { name: 'overview', label: 'Overview', shortLabel: 'Overview', hash: '#/overview', icon: 'overview' },
  {
    name: 'library',
    label: 'Media Library',
    shortLabel: 'Library',
    hash: '#/library',
    icon: 'library',
  },
  { name: 'editor', label: 'Media Editor', shortLabel: 'Editor', hash: '#/editor', icon: 'editor' },
  {
    name: 'settings',
    label: 'Device Settings',
    shortLabel: 'Settings',
    hash: '#/settings',
    icon: 'settings',
  },
];
