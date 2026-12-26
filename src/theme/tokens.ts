import { Platform } from 'react-native';

export interface Colors {
  bg: string;
  surface: string;
  elevated: string;
  fill: string;
  fillStrong: string;
  text: string;
  textSecondary: string;
  textTertiary: string;
  separator: string;
  accent: string;
  accentSoft: string;
  onAccent: string;
  danger: string;
  success: string;
  overlay: string;
  tabBar: string;
}

export const light: Colors = {
  bg: '#F6F6F8',
  surface: '#FFFFFF',
  elevated: '#FFFFFF',
  fill: 'rgba(16,16,24,0.05)',
  fillStrong: 'rgba(16,16,24,0.09)',
  text: '#0D0D12',
  textSecondary: '#6A6A75',
  textTertiary: '#7A7A85',
  separator: 'rgba(16,16,24,0.08)',
  accent: '#6B4EFF',
  accentSoft: 'rgba(107,78,255,0.12)',
  onAccent: '#FFFFFF',
  danger: '#E5484D',
  success: '#30A46C',
  overlay: 'rgba(0,0,0,0.35)',
  tabBar: 'rgba(246,246,248,0.82)',
};

export const dark: Colors = {
  bg: '#0B0B0F',
  surface: '#15151B',
  elevated: '#1D1D25',
  fill: 'rgba(255,255,255,0.06)',
  fillStrong: 'rgba(255,255,255,0.11)',
  text: '#F4F4F6',
  textSecondary: '#9A9AA6',
  textTertiary: '#7C7C88',
  separator: 'rgba(255,255,255,0.08)',
  accent: '#8E7BFF',
  accentSoft: 'rgba(142,123,255,0.16)',
  onAccent: '#FFFFFF',
  danger: '#FF6369',
  success: '#3DD68C',
  overlay: 'rgba(0,0,0,0.55)',
  tabBar: 'rgba(11,11,15,0.78)',
};

export type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger';

/** A button's background and text colours; `onDark` is for surfaces that are always dark (the player). */
export function buttonColors(kind: ButtonKind, colors: Colors, onDark = false) {
  if (onDark) {
    const veil = 'rgba(255,255,255,0.16)';
    return {
      bg: { primary: '#FFFFFF', secondary: veil, ghost: 'transparent', danger: veil }[kind],
      fg: { primary: '#111116', secondary: '#FFFFFF', ghost: '#FFFFFF', danger: '#FF8A8F' }[kind],
    };
  }
  return {
    bg: { primary: colors.accent, secondary: colors.fill, ghost: 'transparent', danger: colors.fill }[
      kind
    ],
    fg: {
      primary: colors.onAccent,
      secondary: colors.text,
      ghost: colors.accent,
      danger: colors.danger,
    }[kind],
  };
}

const family = Platform.select({ ios: 'System', default: undefined });

export const type = {
  display: { fontFamily: family, fontSize: 32, lineHeight: 38, fontWeight: '800' as const, letterSpacing: -0.6 },
  title: { fontFamily: family, fontSize: 22, lineHeight: 28, fontWeight: '700' as const, letterSpacing: -0.3 },
  headline: { fontFamily: family, fontSize: 17, lineHeight: 22, fontWeight: '600' as const, letterSpacing: -0.2 },
  body: { fontFamily: family, fontSize: 16, lineHeight: 21, fontWeight: '400' as const },
  callout: { fontFamily: family, fontSize: 15, lineHeight: 20, fontWeight: '500' as const },
  subhead: { fontFamily: family, fontSize: 13, lineHeight: 18, fontWeight: '500' as const },
  caption: { fontFamily: family, fontSize: 11, lineHeight: 14, fontWeight: '600' as const, letterSpacing: 0.4 },
};

export type TypeVariant = keyof typeof type;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 };
export const radius = { sm: 6, md: 10, lg: 14, xl: 20, xxl: 28, full: 999 };

export const motion = {
  fast: 160,
  base: 240,
  slow: 360,
  spring: { damping: 20, stiffness: 220, mass: 0.9 },
  softSpring: { damping: 26, stiffness: 180, mass: 1 },
};

export const layout = {
  tabBarHeight: 58,
  miniPlayerHeight: 64,
  rowHeight: 64,
  gutter: 20,
  /** The voice assistant's floating mic. */
  micSize: 52,
};
