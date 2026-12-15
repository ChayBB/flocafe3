'use client';

import { Fragment, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { highlightRanges, variantDisplayName, type SearchHit } from '@shared/smart-search';
import type { Product, ProductVariant } from '@/lib/types';
import { priceUnitOf } from '@/lib/product-variants';
import { UnitPrice } from '@/components/pos/UnitPrice';

export interface ResolvedHit {
  hit: SearchHit;
  product: Product;
  variant: ProductVariant | null;
  soldOut: boolean;
}

function Highlighted({ text, pieces }: { text: string; pieces: string[] }) {
  const ranges = highlightRanges(text, pieces);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end], i) => {
    if (start > at) parts.push(<Fragment key={`t${i}`}>{text.slice(at, start)}</Fragment>);
    parts.push(
      <mark key={`m${i}`} className="rounded-sm bg-orange-100 text-inherit dark:bg-orange-900/50">
        {text.slice(start, end)}
      </mark>,
    );
    at = end;
  });
  if (at < text.length) parts.push(<Fragment key="rest">{text.slice(at)}</Fragment>);
  return <>{parts}</>;
}

/** Search results as one list: each row is a dish or a dish with the option the query named. */
export function SmartSearchResults({
  results,
  currency,
  format,
  disabled,
  onPick,
}: {
  results: ResolvedHit[];
  currency: string;
  format: (amount: number) => string;
  disabled: boolean;
  onPick: (result: ResolvedHit) => void;
}) {
  const t = useTranslations('pos');
  if (results.length === 0) {
    return (
      <p
        data-testid="smart-search-empty"
        className="py-10 text-center text-sm text-muted-foreground"
      >
        {t('smartSearchEmpty')}
      </p>
    );
  }
  return (
    <ul data-testid="smart-search-results" className="flex flex-col gap-2 pb-2">
      {results.map((result) => {
        const { hit, product, variant, soldOut } = result;
        const name = variant ? variantDisplayName(product.name, variant.name) : product.name;
        const price = Number(variant?.price ?? product.price);
        const unit = priceUnitOf(product);
        return (
          <li key={`${hit.productId}:${hit.variantId ?? ''}`}>
            <button
              type="button"
              data-testid="smart-search-result"
              data-product-id={product.id}
              data-variant-id={variant?.id ?? ''}
              disabled={disabled || soldOut}
              onClick={() => onPick(result)}
              className="flex w-full items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-start touch-manipulation transition-colors hover:border-brand/40 active:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-55"
            >
              <span className="min-w-0 flex-1">
                <span className="menu-display-name line-clamp-2 text-base font-semibold leading-snug text-foreground">
                  <Highlighted text={name} pieces={hit.pieces} />
                </span>
                {variant && (
                  <span className="mt-0.5 block text-sm text-muted-foreground">
                    {t('smartSearchOption', { name: variant.name })}{' '}
                    <span
                      aria-hidden="true"
                      className="font-bold text-orange-600 dark:text-orange-400"
                    >
                      ✓
                    </span>
                  </span>
                )}
                {hit.matchedAddons.length > 0 && (
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {t('smartSearchAddonMatch')}
                  </span>
                )}
                <span className="mt-1 flex items-center gap-2 text-sm">
                  <span className="font-semibold text-brand">
                    {unit ? (
                      <UnitPrice amount={price} unit={unit} currency={currency} format={format} />
                    ) : (
                      format(price)
                    )}
                  </span>
                  {soldOut && (
                    <span className="rounded-full border border-red-200 bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700 dark:border-red-800/40 dark:bg-red-950/40 dark:text-red-300">
                      {t('outOfStock')}
                    </span>
                  )}
                </span>
              </span>
              <span
                aria-hidden="true"
                className="shrink-0 rounded-lg bg-orange-600 px-3 py-2 text-sm font-bold text-white dark:bg-orange-500"
              >
                {t('smartSearchSelect')}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
