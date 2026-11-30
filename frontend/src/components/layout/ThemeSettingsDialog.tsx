'use client';

import { useTranslations } from 'use-intl';
import { Sun, Moon, Monitor } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { useThemeModeToggle } from '@/hooks/useThemeModeToggle';
import { LocalFontPicker } from '@/components/settings/LocalFontPicker';

export function ThemeSettingsDialog({
  open,
  onOpenChange,
  canManageSettings,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canManageSettings: boolean;
}) {
  const t = useTranslations('settings');
  const { mode, save, saving } = useThemeModeToggle();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="theme-settings-dialog" className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('themeTitle')}</DialogTitle>
          {canManageSettings && <DialogDescription>{t('localFontHint')}</DialogDescription>}
        </DialogHeader>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label={t('themeTitle')}>
          {(
            [
              ['light', Sun, 'themeLight'],
              ['dark', Moon, 'themeDark'],
              ['system', Monitor, 'themeSystem'],
            ] as const
          ).map(([value, Icon, label]) => (
            <button
              key={value}
              type="button"
              disabled={saving}
              aria-pressed={mode === value}
              onClick={() => void save(value)}
              className={`flex min-h-12 items-center justify-center gap-2 rounded-lg border px-2 text-sm disabled:opacity-50 ${mode === value ? 'border-brand bg-brand-light text-brand' : 'border-border'}`}
            >
              <Icon size={18} aria-hidden="true" />
              {t(label)}
            </button>
          ))}
        </div>
        {open && canManageSettings && <LocalFontPicker />}
      </DialogContent>
    </Dialog>
  );
}
