import localFont from 'next/font/local';

export const localUiFont = localFont({
  src: [
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-Thin.ttf',
      weight: '100',
      style: 'normal',
    },
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-Light.ttf',
      weight: '300',
      style: 'normal',
    },
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-Text.ttf',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-Medium.ttf',
      weight: '500',
      style: 'normal',
    },
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-SemiBold.ttf',
      weight: '600',
      style: 'normal',
    },
    {
      path: '../../public/fonts/sukhumvit-set/SukhumvitSet-Bold.ttf',
      weight: '700',
      style: 'normal',
    },
  ],
  variable: '--font-sukhumvit',
  display: 'swap',
  preload: false,
});

export const thSarabunNewFont = localFont({
  src: [
    { path: '../../public/fonts/th-sarabun-new/THSarabunNew.ttf', weight: '400', style: 'normal' },
    {
      path: '../../public/fonts/th-sarabun-new/THSarabunNew-Bold.ttf',
      weight: '700',
      style: 'normal',
    },
  ],
  variable: '--font-th-sarabun-new',
  display: 'swap',
  preload: false,
});

export const floSansCondensedFont = localFont({
  src: [
    {
      path: '../../public/fonts/flo-sans-condensed/FloSansCondensed-Thin.woff2',
      weight: '100',
      style: 'normal',
    },
    {
      path: '../../public/fonts/flo-sans-condensed/FloSansCondensed-ExtraLight.woff2',
      weight: '200',
      style: 'normal',
    },
    {
      path: '../../public/fonts/flo-sans-condensed/FloSansCondensed-Light.woff2',
      weight: '300',
      style: 'normal',
    },
    {
      path: '../../public/fonts/flo-sans-condensed/FloSansCondensed-Regular.woff2',
      weight: '400',
      style: 'normal',
    },
    {
      path: '../../public/fonts/flo-sans-condensed/FloSansCondensed-Medium.woff2',
      weight: '500',
      style: 'normal',
    },
  ],
  variable: '--font-flo-sans-condensed',
  display: 'swap',
  preload: false,
});

export const uiFontVariables = [
  localUiFont.variable,
  thSarabunNewFont.variable,
  floSansCondensedFont.variable,
].join(' ');
