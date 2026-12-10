'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { useFormatDate } from '@/hooks/useFormatDate';
import { parseScheduledForInput } from '@/lib/scheduled-time';
import { SOCIAL_POST_MAX, type SendMode, type SocialPostStatus } from '@shared/marketing';
import { marketingApi, marketingErrorCode, type SocialPost } from './marketing-api';

interface Draft {
  id?: string;
  message: string;
  link: string;
}

const EMPTY: Draft = { message: '', link: '' };

const STATUS_KEYS: Record<SocialPostStatus, string> = {
  draft: 'postStatusDraft',
  scheduled: 'postStatusScheduled',
  publishing: 'postStatusPublishing',
  published: 'postStatusPublished',
  failed: 'postStatusFailed',
};

const ERROR_KEYS: Record<string, string> = {
  message_required: 'postMessageRequired',
  message_too_long: 'postMessageRequired',
  link_invalid: 'linkInvalid',
  schedule_invalid: 'scheduleInvalid',
  post_locked: 'postLocked',
  live_unavailable: 'liveUnavailableFacebook',
};

export function SocialPanel() {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.social.manage');
  const canPublish = tenantCan(tenant, 'marketing.social.publish');
  const timezone = tenant?.timezone || 'UTC';
  const { formatDate, formatTime } = useFormatDate();
  const [posts, setPosts] = useState<SocialPost[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [selected, setSelected] = useState<SocialPost | null>(null);
  const [scheduleInput, setScheduleInput] = useState('');
  const [sendMode, setSendMode] = useState<SendMode>('dry_run');
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [busy, setBusy] = useState(false);

  const showError = useCallback(
    (error: unknown) => {
      const key = ERROR_KEYS[marketingErrorCode(error) ?? ''];
      toast.error(key ? t(key as 'postLocked') : t('saveFailed'));
    },
    [t],
  );

  const reload = useCallback(() => {
    marketingApi
      .socialPosts()
      .then(setPosts)
      .catch(() => toast.error(t('loadFailed')));
    marketingApi
      .campaignSettings()
      .then((settings) => setSendMode(settings.sendMode))
      .catch(() => undefined);
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const open = (post: SocialPost) => {
    setSelected(post);
    setScheduleInput('');
    setDraft({ id: post.id, message: post.message, link: post.link ?? '' });
  };

  const startNew = () => {
    setSelected(null);
    setScheduleInput('');
    setDraft(EMPTY);
  };

  const applySaved = (post: SocialPost) => {
    setSelected(post);
    setDraft({ id: post.id, message: post.message, link: post.link ?? '' });
    reload();
  };

  const save = async (): Promise<SocialPost | null> => {
    if (!draft.message.trim()) {
      toast.error(t('postMessageRequired'));
      return null;
    }
    try {
      const saved = await marketingApi.saveSocialPost({
        id: draft.id,
        message: draft.message,
        link: draft.link.trim() || null,
      });
      applySaved(saved);
      return saved;
    } catch (error) {
      showError(error);
      return null;
    }
  };

  const schedule = async () => {
    const check = parseScheduledForInput({ input: scheduleInput, timezone });
    if (!check.ok) {
      toast.error(t('scheduleInvalid'));
      return;
    }
    const saved = await save();
    if (!saved) return;
    try {
      applySaved(await marketingApi.scheduleSocialPost(saved.id, check.isoUtc));
      setScheduleInput('');
      toast.success(t('postScheduled'));
    } catch (error) {
      showError(error);
    }
  };

  const unschedule = async () => {
    if (!selected) return;
    try {
      applySaved(await marketingApi.unscheduleSocialPost(selected.id));
    } catch (error) {
      showError(error);
    }
  };

  const publish = async () => {
    const target = selected && !editable ? selected : await save();
    if (!target) return;
    setBusy(true);
    try {
      const post = await marketingApi.publishSocialPost(target.id);
      setConfirmPublish(false);
      applySaved(post);
      if (post.status === 'published') toast.success(t('postPublished'));
      else toast.error(t('postFailed', { error: post.error ?? '' }));
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await marketingApi.deleteSocialPost(id);
      if (draft.id === id) startNew();
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const status = selected?.status ?? 'draft';
  const editable = canManage && (status === 'draft' || status === 'failed');
  const when = (at: string) => `${formatDate(at)} ${formatTime(at)}`;
  const length = [...draft.message].length;

  return (
    <div className="grid gap-5 lg:grid-cols-[18rem_1fr]" data-testid="marketing-social">
      <div className="space-y-2">
        {canManage && (
          <Button type="button" variant="outline" className="w-full" onClick={startNew}>
            {t('newPost')}
          </Button>
        )}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {posts.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('noPosts')}</li>
          )}
          {posts.map((post) => (
            <li key={post.id} className="flex items-center gap-2 px-3 py-2">
              <button
                type="button"
                className="min-w-0 flex-1 text-start"
                onClick={() => open(post)}
              >
                <span className="block truncate text-sm font-medium text-foreground">
                  {post.message || '—'}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {t(STATUS_KEYS[post.status] as 'postStatusDraft')}
                  {post.status === 'scheduled' && post.scheduled_at
                    ? ` · ${when(post.scheduled_at)}`
                    : ''}
                </span>
              </button>
              {canManage && post.status !== 'published' && post.status !== 'publishing' && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('remove')}
                  onClick={() => remove(post.id)}
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-4">
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('postMessage')}</span>
          <textarea
            className="min-h-32 w-full rounded-md border border-input bg-background p-2 text-sm"
            maxLength={SOCIAL_POST_MAX}
            value={draft.message}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, message: e.target.value })}
          />
          <span className="mt-1 block text-end text-xs text-muted-foreground">
            {t('postCounter', { length, max: SOCIAL_POST_MAX })}
          </span>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('postLink')}</span>
          <Input
            type="url"
            dir="ltr"
            placeholder="https://"
            value={draft.link}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, link: e.target.value })}
          />
        </label>

        {selected && (
          <div className="space-y-1 text-sm text-muted-foreground" data-testid="social-post-status">
            <p className="font-medium text-foreground">
              {t(STATUS_KEYS[selected.status] as 'postStatusDraft')}
            </p>
            {selected.scheduled_at && selected.status === 'scheduled' && (
              <p>{t('postScheduledFor', { when: when(selected.scheduled_at) })}</p>
            )}
            {selected.published_at && (
              <p>{t('postPublishedAt', { when: when(selected.published_at) })}</p>
            )}
            {selected.status === 'failed' && selected.error && (
              <p className="text-destructive">{t('postFailed', { error: selected.error })}</p>
            )}
            {selected.attempts > 0 && <p>{t('postAttempts', { count: selected.attempts })}</p>}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-2">
          {editable && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void save().then((s) => s && toast.success(t('saved')))}
            >
              {t('save')}
            </Button>
          )}
          {canPublish && (editable || status === 'scheduled') && (
            <Button type="button" onClick={() => setConfirmPublish(true)}>
              <Send size={15} className="me-1" />
              {status === 'failed' ? t('publishRetry') : t('publishNow')}
            </Button>
          )}
          {canPublish && status === 'scheduled' && (
            <Button type="button" variant="outline" onClick={unschedule}>
              {t('unschedulePost')}
            </Button>
          )}
        </div>

        {canPublish && editable && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">{t('postScheduleAt')}</span>
              <DatePickerInput
                type="datetime-local"
                data-testid="social-schedule-input"
                value={scheduleInput}
                onChange={(e) => setScheduleInput(e.target.value)}
                className="min-h-9 rounded-md border border-input bg-background ps-2 text-sm"
              />
            </label>
            <Button type="button" variant="outline" disabled={!scheduleInput} onClick={schedule}>
              {t('schedulePost')}
            </Button>
          </div>
        )}
      </div>

      <Dialog open={confirmPublish} onOpenChange={setConfirmPublish}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('publishConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {sendMode === 'mock' ? t('publishConfirmMock') : t('publishConfirmDryRun')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmPublish(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" disabled={busy} onClick={publish}>
              {t('publishNow')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
