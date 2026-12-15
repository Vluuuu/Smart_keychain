import type { AppRoute } from '../app/routing';
import { Icon } from './Icon';
import { NAV_ITEMS } from './navItems';

interface MobileNavProps {
  route: AppRoute;
}

export function MobileNav({ route }: MobileNavProps) {
  return (
    <nav className="mobile-nav" aria-label="Studio sections">
      {NAV_ITEMS.map((item) => {
        const active = route.name === item.name;
        return (
          <a
            key={item.name}
            className={`mobile-nav__item${active ? ' is-active' : ''}`}
            href={item.hash}
            aria-current={active ? 'page' : undefined}
          >
            <span className="mobile-nav__icon">
              <Icon name={item.icon} size={20} />
            </span>
            <span className="mobile-nav__label">{item.shortLabel}</span>
          </a>
        );
      })}
    </nav>
  );
}
