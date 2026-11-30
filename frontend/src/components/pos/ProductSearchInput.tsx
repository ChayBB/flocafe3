'use client';

import { useRef, type RefObject } from 'react';
import { Search, X } from 'lucide-react';
import { useTranslations } from 'use-intl';

export function ProductSearchInput({
  value,
  onChange,
  placeholder,
  inputRef,
  onFocusChange,
  onSubmit,
  flat = false,
  collapsed = false,
  showShortcut = false,
  disabled = false,
  testId,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  onFocusChange?: (focused: boolean) => void;
  onSubmit?: (value: string) => void;
  flat?: boolean;
  collapsed?: boolean;
  showShortcut?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  const t = useTranslations('common');
  const localInputRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localInputRef;

  return (
    <div className={`relative ${flat ? `shrink-0 pb-1 ${collapsed ? 'w-9' : 'w-40'}` : 'mb-2'}`}>
      <Search
        size={collapsed ? 18 : 16}
        className={`absolute top-1/2 -translate-y-1/2 pointer-events-none ${collapsed ? 'start-2.5 -mt-0.5 text-foreground' : 'start-3 text-muted-foreground'}`}
      />
      <input
        ref={ref}
        type="text"
        role="searchbox"
        aria-label={placeholder}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => onFocusChange?.(true)}
        onBlur={() => onFocusChange?.(false)}
        onKeyDown={(event) => {
          if (
            event.nativeEvent?.isComposing ||
            (event as { isComposing?: boolean }).isComposing ||
            event.keyCode === 229
          ) {
            return;
          }
          if (event.key === 'Escape' && value) {
            event.stopPropagation();
            onChange('');
            return;
          }
          if (event.key === 'Enter') onSubmit?.(event.currentTarget.value);
        }}
        placeholder={placeholder}
        data-testid={testId}
        className={`w-full py-2 border outline-none transition-colors text-sm disabled:opacity-50 ${collapsed ? 'px-0' : 'ps-9 pe-8'} ${
          flat
            ? `bg-muted/60 border-transparent rounded-full focus:border-brand/40 ${collapsed ? 'cursor-pointer placeholder:text-transparent' : ''}`
            : 'bg-card border-border rounded-xl focus:border-brand'
        }`}
      />
      {value ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            onChange('');
            ref.current?.focus();
          }}
          aria-label={t('clear')}
          data-testid={testId ? `${testId}-clear` : undefined}
          className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <X size={14} />
        </button>
      ) : (
        showShortcut && (
          <kbd className="hidden sm:inline-flex absolute end-3 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded border border-border bg-muted text-[10px] font-mono text-muted-foreground pointer-events-none">
            /
          </kbd>
        )
      )}
    </div>
  );
}
