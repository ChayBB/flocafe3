'use client';

import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Pin, Search, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import type { Product } from '@/lib/types';
import { Ltr } from '@/components/layout/Ltr';
import { FONT_SCALE_MIN, FONT_SCALE_MAX, FONT_SCALE_STEP } from '@/lib/font-scale';

const SEARCH_RESULTS = 20;

export function QuickOrderPinsDrawer({
  open,
  onOpenChange,
  pins,
  products,
  maxPins,
  canSaveForStore,
  savingForStore,
  usingStorePins,
  formatPrice,
  onChange,
  onReset,
  onSaveForStore,
  fontScale,
  onFontScale,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pins: Product[];
  products: Product[];
  maxPins: number;
  canSaveForStore: boolean;
  savingForStore: boolean;
  usingStorePins: boolean;
  formatPrice: (amount: number) => string;
  onChange: (ids: string[]) => void;
  onReset: () => void;
  onSaveForStore: () => void;
  fontScale: number;
  onFontScale: (scale: number) => void;
}) {
  const t = useTranslations('serverApp');
  const kds = useTranslations('kds');
  const profile = useTranslations('staffProfile');
  const [sizeOpen, setSizeOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ids = pins.map((product) => product.id);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const pinned = new Set(pins.map((product) => product.id));
    return products
      .filter((product) => !pinned.has(product.id) && product.name.toLowerCase().includes(needle))
      .slice(0, SEARCH_RESULTS);
  }, [query, products, pins]);
  const move = (index: number, delta: number) => {
    const next = [...ids];
    const [moved] = next.splice(index, 1);
    next.splice(index + delta, 0, moved);
    onChange(next);
  };
  const full = ids.length >= maxPins;
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        className="max-h-[85dvh] text-foreground"
        data-testid="quick-order-pins-drawer"
      >
        <DrawerHeader className="shrink-0 px-4 pb-2 pt-2">
          <DrawerTitle className="text-base font-semibold">{t('quickOrderPinsTitle')}</DrawerTitle>
          <DrawerDescription className="text-xs text-muted-foreground">
            {t('quickOrderPinsCount', { count: ids.length, max: maxPins })}
          </DrawerDescription>
        </DrawerHeader>
        <div className="shrink-0 px-4 pb-3">
          <button
            type="button"
            data-testid="quick-order-size-toggle"
            aria-label={profile('fontSize')}
            aria-expanded={sizeOpen}
            onClick={() => setSizeOpen(!sizeOpen)}
            className="flex h-10 items-center gap-1 rounded-lg bg-muted px-3 font-semibold"
          >
            <span className="text-xs">A</span>
            <span className="text-xl">A</span>
          </button>
          {sizeOpen && (
            <div
              role="group"
              aria-label={profile('fontSize')}
              className="mt-2 flex items-center gap-3"
            >
              <button
                type="button"
                data-testid="quick-order-size-smaller"
                aria-label={kds('fontSizeSmaller')}
                disabled={fontScale <= FONT_SCALE_MIN}
                onClick={() => onFontScale(fontScale - FONT_SCALE_STEP)}
                className="size-10 rounded-lg bg-muted text-xl disabled:opacity-40"
              >
                −
              </button>
              <span aria-live="polite" className="tabular-nums">
                {fontScale}%
              </span>
              <button
                type="button"
                data-testid="quick-order-size-larger"
                aria-label={kds('fontSizeLarger')}
                disabled={fontScale >= FONT_SCALE_MAX}
                onClick={() => onFontScale(fontScale + FONT_SCALE_STEP)}
                className="size-10 rounded-lg bg-muted text-xl disabled:opacity-40"
              >
                +
              </button>
            </div>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <label className="relative mb-3 block">
            <Search
              size={16}
              className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="search"
              data-testid="quick-order-pins-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('quickOrderPinsSearch')}
              className="w-full rounded-full border border-transparent bg-muted/60 py-2 pe-3 ps-9 text-sm outline-none focus:border-brand/40"
            />
          </label>
          {matches.length > 0 && (
            <ul
              data-testid="quick-order-pins-matches"
              className="mb-4 divide-y divide-border rounded-xl border border-border"
            >
              {matches.map((product) => (
                <li key={product.id} className="flex items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{product.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    <Ltr>{formatPrice(Number(product.price))}</Ltr>
                  </span>
                  <button
                    type="button"
                    disabled={full}
                    data-testid="quick-order-pins-add"
                    aria-label={t('quickOrderPinItem', { item: product.name })}
                    onClick={() => onChange([...ids, product.id])}
                    className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand text-white disabled:opacity-40"
                  >
                    <Pin size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pins.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t('quickOrderEmptyPinned')}
            </p>
          ) : (
            <ol
              data-testid="quick-order-pins-list"
              className="divide-y divide-border rounded-xl border border-border"
            >
              {pins.map((product, index) => (
                <li
                  key={product.id}
                  data-product-id={product.id}
                  className="flex items-center gap-1 px-3 py-1.5"
                >
                  <span className="w-6 shrink-0 text-xs text-muted-foreground">
                    <Ltr>{index + 1}</Ltr>
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">{product.name}</span>
                  <button
                    type="button"
                    disabled={index === 0}
                    data-testid="quick-order-pins-up"
                    aria-label={t('quickOrderMoveUp', { item: product.name })}
                    onClick={() => move(index, -1)}
                    className="flex size-9 items-center justify-center rounded-full hover:bg-muted disabled:opacity-30"
                  >
                    <ArrowUp size={16} />
                  </button>
                  <button
                    type="button"
                    disabled={index === pins.length - 1}
                    data-testid="quick-order-pins-down"
                    aria-label={t('quickOrderMoveDown', { item: product.name })}
                    onClick={() => move(index, 1)}
                    className="flex size-9 items-center justify-center rounded-full hover:bg-muted disabled:opacity-30"
                  >
                    <ArrowDown size={16} />
                  </button>
                  <button
                    type="button"
                    data-testid="quick-order-pins-remove"
                    aria-label={t('quickOrderUnpinItem', { item: product.name })}
                    onClick={() => onChange(ids.filter((id) => id !== product.id))}
                    className="flex size-9 items-center justify-center rounded-full text-red-600 hover:bg-muted"
                  >
                    <X size={16} />
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="quick-order-pins-reset"
              disabled={usingStorePins}
              onClick={onReset}
              className="min-h-10 flex-1 rounded-full border border-border px-4 text-sm font-medium disabled:opacity-40"
            >
              {t('quickOrderResetPins')}
            </button>
            {canSaveForStore && (
              <button
                type="button"
                data-testid="quick-order-pins-save-store"
                disabled={savingForStore}
                onClick={onSaveForStore}
                className="min-h-10 flex-1 rounded-full bg-brand px-4 text-sm font-medium text-white disabled:opacity-50"
              >
                {t('quickOrderSaveStorePins')}
              </button>
            )}
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
