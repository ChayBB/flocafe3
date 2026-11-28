'use client';

import { useEffect } from 'react';
import { useTranslations } from 'use-intl';
import { Plus, X } from 'lucide-react';
import type { Recommendation } from '@shared/smart-menu';
import type { Suggestion } from '@/lib/smart-menu-client';

const REASON: Record<
  Recommendation['type'],
  'reasonAddon' | 'reasonUpgrade' | 'reasonBasketCompletion' | 'reasonTogether' | 'reasonGoesWith'
> = {
  addon: 'reasonAddon',
  upgrade: 'reasonUpgrade',
  basket_completion: 'reasonBasketCompletion',
  frequently_bought_together: 'reasonTogether',
  cross_sell: 'reasonGoesWith',
  complementary: 'reasonGoesWith',
};

interface Props {
  suggestions: Suggestion[];
  formatPrice: (amount: number) => string;
  onPick: (suggestion: Suggestion) => void;
  onDismiss: (suggestion: Suggestion) => void;
  /** Called once per suggestion while it is on screen. */
  onShown?: (suggestion: Suggestion) => void;
  variant?: 'inline' | 'sheet';
  onClose?: () => void;
  imageFor?: (suggestion: Suggestion) => string | null | undefined;
}

/** Up to three suggestions; picking one only opens the item, nothing is added on its own. */
export function SuggestionStrip({
  suggestions,
  formatPrice,
  onPick,
  onDismiss,
  onShown,
  variant = 'inline',
  onClose,
  imageFor,
}: Props) {
  const t = useTranslations('smartMenu');
  const keys = suggestions.map((s) => s.recommendation.key).join('|');
  useEffect(() => {
    suggestions.forEach((suggestion) => onShown?.(suggestion));
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
  if (!suggestions.length) return null;

  const reason = (suggestion: Suggestion) => t(REASON[suggestion.recommendation.type]);

  const cards = (
    <ul className={variant === 'sheet' ? 'grid gap-2' : 'flex gap-2 overflow-x-auto pb-1'}>
      {suggestions.map((suggestion) => {
        const image = imageFor?.(suggestion);
        return (
          <li
            key={suggestion.recommendation.key}
            data-testid="smart-suggestion"
            className={`flex items-center gap-2 rounded-lg border border-border bg-card p-1.5 ${
              variant === 'sheet' ? '' : 'min-w-[200px] max-w-[240px] shrink-0'
            }`}
          >
            {image ? (
              <img src={image} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" />
            ) : null}
            <button
              type="button"
              onClick={() => onPick(suggestion)}
              className="min-w-0 flex-1 text-start"
            >
              <span className="block truncate text-sm font-semibold">
                {suggestion.product.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {reason(suggestion)} · {formatPrice(Number(suggestion.product.price) || 0)}
              </span>
            </button>
            <button
              type="button"
              aria-label={t('add')}
              onClick={() => onPick(suggestion)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-white"
            >
              <Plus size={16} />
            </button>
            <button
              type="button"
              aria-label={t('dismiss')}
              onClick={() => onDismiss(suggestion)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X size={14} />
            </button>
          </li>
        );
      })}
    </ul>
  );

  if (variant === 'sheet') {
    return (
      <div
        className="fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-border bg-background p-3 shadow-2xl"
        role="dialog"
        aria-label={t('title')}
        data-testid="smart-suggestion-sheet"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-bold">{t('title')}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-muted"
          >
            <X size={18} />
          </button>
        </div>
        {cards}
      </div>
    );
  }
  return (
    <section aria-label={t('title')} className="px-1 py-1.5" data-testid="smart-suggestion-strip">
      <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{t('title')}</h3>
      {cards}
    </section>
  );
}
