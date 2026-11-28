import type { ReactNode } from 'react';
import type { BestsellerBadgeStyle } from '@shared/bestseller';
import type { SmartBadgeType } from '@shared/smart-menu';

const RED_ORANGE = 'linear-gradient(135deg, #E51E36 0%, #FF8B28 100%)';
const GOLD = 'linear-gradient(135deg, #B8860B 0%, #F5D76E 55%, #C9971C 100%)';

function FlameIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="w-[1.1em] h-[1.1em] shrink-0"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2c1 3.5-1.5 5-1.5 7.5 0 1.4 1 2.5 2.3 2.5 1.6 0 2.4-1.4 2.2-3.3C17.6 10.5 19 13 19 15.5 19 19.1 15.9 22 12 22s-7-2.9-7-6.5c0-4.6 4.4-6.6 7-13.5Z" />
    </svg>
  );
}

function CrownIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="w-[1.1em] h-[1.1em] shrink-0"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 11H5L3 7Zm2 13h14v2H5v-2Z" />
    </svg>
  );
}

function Ribbon({
  label,
  background,
  color,
}: {
  label: string;
  background: string;
  color: string;
}) {
  return (
    <span
      data-testid="bestseller-badge"
      className="pointer-events-none select-none absolute top-0 start-0 z-[5] w-[clamp(56px,62%,104px)] aspect-square overflow-hidden"
      style={{ containerType: 'inline-size' }}
    >
      <span
        className="absolute top-[19%] -start-[45%] w-[150%] h-[22%] -rotate-45 flex items-center justify-center font-bold whitespace-nowrap overflow-hidden"
        style={{
          background,
          color,
          fontSize: 'clamp(8px, 11cqw, 12px)',
          boxShadow: '0 2px 4px rgba(0,0,0,0.25)',
        }}
      >
        {label}
      </span>
    </span>
  );
}

function Pill({
  label,
  icon,
  background,
  color,
  bordered = false,
}: {
  label: string;
  icon?: ReactNode;
  background: string;
  color: string;
  bordered?: boolean;
}) {
  return (
    <span
      data-testid="bestseller-badge"
      className="pointer-events-none select-none absolute inset-0 z-[5]"
      style={{ containerType: 'inline-size' }}
    >
      <span
        className={`absolute top-1.5 start-1.5 inline-flex items-center gap-[0.25em] max-w-[calc(100%-12px)] rounded-full px-[0.6em] py-[0.15em] leading-[1.5] font-bold whitespace-nowrap ${bordered ? 'border border-red-200' : ''}`}
        style={{
          background,
          color,
          fontSize: 'clamp(8px, 11cqw, 11px)',
          boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
        }}
      >
        {icon}
        <span className="truncate">{label}</span>
      </span>
    </span>
  );
}

/** Corner badge for a bestselling menu item; drawn over the card, so it never shifts the layout. */
export function BestsellerBadge({ style, label }: { style: BestsellerBadgeStyle; label: string }) {
  switch (style) {
    case 'flame_pill':
      return <Pill label={label} icon={<FlameIcon />} background={RED_ORANGE} color="#fff" />;
    case 'crown_badge':
      return <Pill label={label} icon={<CrownIcon />} background="#1F1A17" color="#F5D76E" />;
    case 'gold_ribbon':
      return <Ribbon label={label} background={GOLD} color="#3B2A00" />;
    case 'minimal_pill':
      return <Pill label={label} background="rgba(255,255,255,0.92)" color="#E51E36" bordered />;
    default:
      return <Ribbon label={label} background={RED_ORANGE} color="#fff" />;
  }
}

const SMART_BADGE_COLORS: Record<
  Exclude<SmartBadgeType, 'bestseller'>,
  { background: string; color: string }
> = {
  sold_out: { background: 'rgba(23,23,23,0.86)', color: '#fff' },
  limited: { background: '#F59E0B', color: '#1F1300' },
  signature: { background: '#1F1A17', color: '#F5D76E' },
  chef_choice: { background: '#0F766E', color: '#fff' },
  new: { background: '#2563EB', color: '#fff' },
  trending: { background: 'linear-gradient(135deg, #DB2777 0%, #F97316 100%)', color: '#fff' },
};

/** The one badge a menu image shows; bestseller keeps the look chosen in its settings. */
export function SmartMenuBadge({
  type,
  label,
  bestsellerStyle,
}: {
  type: SmartBadgeType;
  label: string;
  bestsellerStyle: BestsellerBadgeStyle;
}) {
  if (type === 'bestseller') return <BestsellerBadge style={bestsellerStyle} label={label} />;
  const look = SMART_BADGE_COLORS[type];
  return (
    <span data-smart-badge={type} className="contents">
      <Pill
        label={label}
        icon={
          type === 'trending' ? <FlameIcon /> : type === 'signature' ? <CrownIcon /> : undefined
        }
        background={look.background}
        color={look.color}
      />
    </span>
  );
}
