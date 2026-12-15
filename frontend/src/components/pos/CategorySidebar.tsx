'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export interface SidebarItem {
  key: string;
  label: string;
  active: boolean;
  onSelect: () => void;
}

/** Vertical category list on the left of the staff menu; scrolls on its own and keeps the active item in view. */
export function CategorySidebar({
  items,
  ariaLabel,
  stickyTop,
  maxHeight,
  header,
  headerFixed = false,
  moreLabel,
}: {
  items: SidebarItem[];
  ariaLabel: string;
  stickyTop: number;
  /** Height left under the sticky toolbar in the page's scroll box, so the list scrolls on its own. */
  maxHeight: number | null;
  /** Shown above the categories, such as the staff table list. */
  header?: ReactNode;
  /** Keeps the header in place while only the categories scroll. */
  headerFixed?: boolean;
  /** Label of the button at the bottom that scrolls to the categories below. */
  moreLabel: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const checkMore = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    setMoreBelow(list.scrollTop + list.clientHeight < list.scrollHeight - 4);
  }, []);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    checkMore();
    const observer = new ResizeObserver(checkMore);
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    return () => observer.disconnect();
  }, [checkMore, items.length]);
  const showMore = () => {
    const list = listRef.current;
    if (!list) return;
    list.scrollBy({ top: Math.max(48, list.clientHeight - 64), behavior: 'smooth' });
  };
  const activeKey = items.find((item) => item.active)?.key ?? null;
  useEffect(() => {
    const list = listRef.current;
    const button = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!list || !button) return;
    // The relative scroll box is the button's offset parent, so offsetTop is already inside the list.
    const top = button.offsetTop;
    if (top < list.scrollTop) list.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
    else if (top + button.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTo({
        top: top + button.offsetHeight - list.clientHeight + 8,
        behavior: 'smooth',
      });
    }
  }, [activeKey]);
  const categories = (
    <ul className="flex flex-col gap-1.5">
      {items.map((item) => (
        <li key={item.key}>
          <button
            type="button"
            data-chip-key={item.key}
            aria-pressed={item.active}
            title={item.label}
            onClick={item.onSelect}
            className={`flex min-h-12 w-full items-center justify-center rounded-xl px-1.5 py-1.5 text-center text-[0.8125rem] font-semibold leading-tight transition-colors touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
              item.active
                ? 'bg-orange-600 text-white dark:bg-orange-500'
                : 'bg-muted text-foreground hover:bg-muted/70'
            }`}
          >
            <span className="line-clamp-2 break-words">{item.label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <nav
      data-testid="pos-category-sidebar"
      aria-label={ariaLabel}
      style={{ top: stickyTop, height: maxHeight ?? undefined }}
      className="sticky flex w-[5.75rem] shrink-0 flex-col self-start pe-2 sm:w-28 md:h-full md:self-stretch"
    >
      {headerFixed && header && (
        <div data-testid="pos-sidebar-toolbar" className="shrink-0">
          {header}
        </div>
      )}
      <div
        ref={listRef}
        data-testid="pos-sidebar-categories"
        onScroll={checkMore}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-24 [scrollbar-width:none] md:pb-2"
      >
        <div>
          {!headerFixed && header}
          {categories}
        </div>
      </div>
      {moreBelow && (
        <button
          type="button"
          data-testid="pos-sidebar-more"
          onClick={showMore}
          className="mb-20 mt-1 flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-xl border border-border bg-card text-xs font-semibold text-muted-foreground shadow-sm touch-manipulation hover:bg-muted md:mb-1"
        >
          {moreLabel}
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}
