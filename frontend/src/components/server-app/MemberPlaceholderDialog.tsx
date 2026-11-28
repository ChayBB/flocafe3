'use client';

import { Award, Gift, Search, Star, UserRound } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';

/** Layout preview of the member lookup: every control is inert, and nothing is searched or kept. */
export function MemberPlaceholderDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('serverApp');
  const rows = [
    { icon: UserRound, label: t('quickOrderMemberName') },
    { icon: Star, label: t('quickOrderMemberPoints') },
    { icon: Award, label: t('quickOrderMemberTier') },
    { icon: Gift, label: t('quickOrderMemberPerks') },
  ];
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="max-h-[85dvh] text-foreground" data-testid="member-placeholder">
        <DrawerHeader className="shrink-0 px-4 pb-2 pt-2">
          <DrawerTitle className="text-base font-semibold">{t('quickOrderMember')}</DrawerTitle>
          <DrawerDescription className="text-xs text-muted-foreground">
            {t('quickOrderMemberPreview')}
          </DrawerDescription>
        </DrawerHeader>
        <form
          className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          onSubmit={(event) => event.preventDefault()}
        >
          <div className="mb-4 flex gap-2">
            <input
              type="tel"
              disabled
              autoComplete="off"
              aria-label={t('quickOrderMemberPhone')}
              placeholder={t('quickOrderMemberPhone')}
              className="min-w-0 flex-1 rounded-full border border-border bg-muted/60 px-4 py-2 text-sm disabled:opacity-60"
            />
            <button
              type="button"
              disabled
              className="flex min-h-10 shrink-0 items-center gap-1 rounded-full bg-brand px-4 text-sm font-medium text-white disabled:opacity-50"
            >
              <Search size={15} />
              {t('quickOrderMemberSearch')}
            </button>
          </div>
          <ul className="mb-4 divide-y divide-border rounded-xl border border-border">
            {rows.map(({ icon: Icon, label }) => (
              <li key={label} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <Icon size={16} className="shrink-0 text-brand" />
                <span className="flex-1">{label}</span>
                <span className="text-muted-foreground">—</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            disabled
            className="min-h-10 w-full rounded-full border border-border px-4 text-sm font-medium disabled:opacity-50"
          >
            {t('quickOrderMemberSignUp')}
          </button>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
