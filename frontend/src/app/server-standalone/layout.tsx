import type { Metadata } from 'next';
import '../globals.css';
import { DirectionalToaster } from '@/components/layout/DirectionalToaster';
import { KdsHtmlLang } from '@/components/kds/KdsHtmlLang';

export const metadata: Metadata = {
  title: 'Flo Server App',
  description: 'Tableside ordering for FloCafe',
  // The root manifest starts at /dashboard, which the Server App cannot back.
  manifest: '/server-manifest.json',
};

export default function ServerStandaloneLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="server-app-font h-full bg-slate-50 dark:bg-background">
      <KdsHtmlLang />
      <DirectionalToaster />
      {children}
    </div>
  );
}
