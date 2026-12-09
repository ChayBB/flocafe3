'use client';

import { Link, Pin, SlidersHorizontal, Unlink, UserRound, Zap } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { QuickOrderPanelState, QuickOrderTab } from '@shared/quick-order';
import type { Product } from '@/lib/types';
import { nameToColor } from '@/lib/image-utils';
import { API_BASE_URL } from '@/lib/api-base';
import { parseDbTimestamp } from '@/lib/utils';
import { Ltr } from '@/components/layout/Ltr';

const ROUND_BUTTON =
  'mb-1 flex size-10 shrink-0 items-center justify-center rounded-full transition-colors duration-150 touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-40';
const INACTIVE_ACTION = 'bg-muted/60 text-foreground hover:bg-muted';
const ACTIVE_ACTION = 'bg-brand-light text-brand dark:bg-brand/25';

export function quickOrderImageUrl(product: Product): string | null {
  if (!product.has_image) return null;
  const version = product.updated_at ? parseDbTimestamp(product.updated_at).getTime() : 0;
  return `${API_BASE_URL}/products/${product.id}/image?t=${version}`;
}

export function QuickOrderToolbar({
  state,
  stickyEnabled,
  showMember,
  compact,
  onToggle,
  onPin,
  onUnpin,
  onMember,
}: {
  state: QuickOrderPanelState;
  stickyEnabled: boolean;
  showMember: boolean;
  /** While the search field is open there is only room for the Quick Order button. */
  compact: boolean;
  onToggle: () => void;
  onPin: () => void;
  onUnpin: () => void;
  /** Absent while the member lookup is not available, which leaves the button disabled. */
  onMember?: () => void;
}) {
  const t = useTranslations('serverApp');
  const open = state !== 'closed';
  const pinned = state === 'pinned';
  return (
    // Keeps an open search field focused, so it does not fold and slide these buttons mid-click.
    <div
      data-testid="quick-order-toolbar"
      className="flex shrink-0 items-center gap-1.5"
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        data-testid="quick-order-toggle"
        aria-pressed={open}
        aria-label={t('quickOrder')}
        title={t('quickOrder')}
        onClick={onToggle}
        className={`${ROUND_BUTTON} border-2 text-orange-500 ${open ? 'border-white bg-orange-500/25' : 'border-transparent bg-muted/60 hover:bg-muted'}`}
      >
        <Zap size={18} fill="none" strokeWidth={2} />
      </button>
      {stickyEnabled && !compact && (
        <button
          type="button"
          data-testid="quick-order-pin"
          aria-pressed={pinned}
          aria-label={pinned ? t('quickOrderUnpinPanel') : t('quickOrderPinPanel')}
          title={pinned ? t('quickOrderUnpinPanel') : t('quickOrderPinPanel')}
          onClick={pinned ? onUnpin : onPin}
          className={`${ROUND_BUTTON} ${pinned ? ACTIVE_ACTION : INACTIVE_ACTION}`}
        >
          {pinned ? <Unlink size={18} /> : <Link size={18} />}
        </button>
      )}
      {pinned && showMember && !compact && (
        <button
          type="button"
          data-testid="quick-order-member"
          aria-label={t('quickOrderMember')}
          title={onMember ? t('quickOrderMember') : t('quickOrderMemberSoon')}
          disabled={!onMember}
          onClick={onMember}
          className={`${ROUND_BUTTON} bg-muted/60 text-foreground hover:bg-muted`}
        >
          <UserRound size={18} />
        </button>
      )}
    </div>
  );
}

export interface QuickOrderCardInfo {
  product: Product;
  quantity: number;
  soldOut: boolean;
}

function QuickOrderCard({
  info,
  disabled,
  formatPrice,
  onAdd,
}: {
  info: QuickOrderCardInfo;
  disabled: boolean;
  formatPrice: (amount: number) => string;
  onAdd: (product: Product) => void;
}) {
  const t = useTranslations('serverApp');
  const { product, quantity, soldOut } = info;
  const image = quickOrderImageUrl(product);
  const blocked = disabled || soldOut;
  return (
    <li
      data-testid="quick-order-card"
      data-product-id={product.id}
      className="relative w-[5.4rem] shrink-0"
    >
      <button
        type="button"
        data-testid="quick-order-add"
        disabled={blocked}
        aria-label={t('quickOrderAdd', { item: product.name })}
        onClick={() => onAdd(product)}
        className="flex w-full flex-col items-stretch text-start touch-manipulation transition-opacity duration-150 active:opacity-70 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-xl"
      >
        <span
          data-testid="quick-order-image"
          className="relative block size-[5.4rem] overflow-hidden rounded-xl"
        >
          <span
            className="absolute inset-0 flex items-center justify-center text-lg font-bold text-white/80"
            style={{ backgroundColor: nameToColor(product.name) }}
          >
            {product.name.substring(0, 2).toUpperCase()}
          </span>
          {image && (
            <img
              src={image}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              className="pointer-events-none absolute inset-0 size-full select-none object-cover [-webkit-touch-callout:none]"
              onError={(event) => {
                (event.target as HTMLImageElement).style.display = 'none';
              }}
            />
          )}
          {soldOut ? (
            <span className="absolute inset-x-1 bottom-1 rounded-full bg-red-600 px-1 py-0.5 text-center text-[10px] font-bold text-white">
              {t('quickOrderSoldOut')}
            </span>
          ) : (
            <span className="absolute bottom-1 end-1 flex size-5 items-center justify-center rounded-full bg-brand text-white shadow">
              <Pin size={12} strokeWidth={2} />
            </span>
          )}
          {quantity > 0 && (
            <span
              data-testid="quick-order-qty"
              className="absolute end-0 top-0 flex h-6 min-w-6 items-center justify-center rounded-es-lg bg-brand px-1 text-xs font-bold text-white"
            >
              <Ltr>{quantity}</Ltr>
            </span>
          )}
        </span>
        <span className="menu-display-name mt-1 line-clamp-1 text-[0.7875rem] leading-4 text-foreground">
          <span className="menu-display-ink">{product.name}</span>
        </span>
        <span className="text-xs leading-4 text-muted-foreground">
          <Ltr>{formatPrice(Number(product.price))}</Ltr>
        </span>
      </button>
    </li>
  );
}

export function QuickOrderPanel({
  tab,
  onTab,
  groups,
  lookbackDays,
  disabled,
  canPin,
  formatPrice,
  onAdd,
  onEditPins,
  layout = 'strip',
}: {
  tab: QuickOrderTab;
  onTab: (tab: QuickOrderTab) => void;
  /** Only the groups the store turned on. */
  groups: Partial<Record<QuickOrderTab, QuickOrderCardInfo[]>>;
  lookbackDays: number;
  disabled: boolean;
  canPin: boolean;
  formatPrice: (amount: number) => string;
  onAdd: (product: Product) => void;
  onEditPins: () => void;
  /** 'grid' wraps the cards to fill a whole panel instead of one sideways row. */
  layout?: 'strip' | 'grid';
}) {
  const t = useTranslations('serverApp');
  const tabs = (['pinned', 'frequent', 'recent'] as const).filter((key) => groups[key]);
  const active = groups[tab] ? tab : tabs[0];
  const cards = (active && groups[active]) || [];
  const label: Record<QuickOrderTab, string> = {
    pinned: t('quickOrderTabPinned'),
    frequent: t('quickOrderTabFrequent'),
    recent: t('quickOrderTabRecent'),
  };
  const empty: Record<QuickOrderTab, string> = {
    pinned: t('quickOrderEmptyPinned'),
    frequent: t('quickOrderEmptyFrequent', { days: lookbackDays }),
    recent: t('quickOrderEmptyRecent'),
  };
  return (
    <section
      data-testid="quick-order-panel"
      aria-label={t('quickOrder')}
      className="mb-3 min-w-0 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-200"
    >
      <div className="mb-2 flex items-center gap-1">
        <div
          role="tablist"
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]"
        >
          {tabs.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              data-testid={`quick-order-tab-${key}`}
              aria-selected={key === active}
              onClick={() => onTab(key)}
              className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ${key === active ? 'bg-brand text-white' : 'bg-muted/60 text-foreground'}`}
            >
              {label[key]}
            </button>
          ))}
        </div>
        {canPin && (
          <button
            type="button"
            data-testid="quick-order-edit-pins"
            onClick={onEditPins}
            aria-label={t('quickOrderEditPins')}
            title={t('quickOrderEditPins')}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
          >
            <SlidersHorizontal size={16} />
          </button>
        )}
      </div>
      {cards.length === 0 ? (
        <p
          data-testid="quick-order-empty"
          className="flex h-[112px] items-center justify-center rounded-xl bg-muted/40 px-4 text-center text-xs text-muted-foreground"
        >
          {active ? empty[active] : ''}
        </p>
      ) : (
        <ul
          data-testid="quick-order-items"
          className={
            layout === 'grid'
              ? 'grid grid-cols-[repeat(auto-fill,5.4rem)] justify-between gap-x-2 gap-y-3'
              : 'flex gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:none]'
          }
        >
          {cards.map((info) => (
            <QuickOrderCard
              key={info.product.id}
              info={info}
              disabled={disabled}
              formatPrice={formatPrice}
              onAdd={onAdd}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
