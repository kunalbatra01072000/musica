import { type StyleProp, StyleSheet, type ViewStyle } from 'react-native';

export const BUTTON_HEIGHT = 46;

const OUTER_KEYS = [
  'flex',
  'flexGrow',
  'flexShrink',
  'flexBasis',
  'alignSelf',
  'margin',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'marginHorizontal',
  'marginVertical',
  'marginStart',
  'marginEnd',
  'position',
  'top',
  'bottom',
  'left',
  'right',
  'zIndex',
  'width',
  'minWidth',
  'maxWidth',
] as const;

/**
 * A Button's caller style is mostly about where it sits (`flex: 1` in a row, `alignSelf`,
 * margins), but the colours live on the scaled inner view. Layout keys go to the outer Pressable
 * so they reach the parent. `flex` becomes grow/shrink from a zero basis plus a min height, so
 * `flex: 1` Buttons share a row equally and never collapse to 0 high in a column (the
 * invisible-button bug on the voice cards).
 */
export function splitButtonStyle(style: StyleProp<ViewStyle>): {
  outer: ViewStyle | undefined;
  inner: ViewStyle | undefined;
} {
  const flat = StyleSheet.flatten(style) as ViewStyle | undefined;
  if (!flat) return { outer: undefined, inner: undefined };
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = { ...flat };
  for (const k of OUTER_KEYS) {
    if (k in inner) {
      outer[k] = inner[k];
      delete inner[k];
    }
  }
  if (typeof outer.flex === 'number' && outer.flex > 0) {
    const grow = outer.flex;
    delete outer.flex;
    outer.flexGrow ??= grow;
    outer.flexShrink ??= 1;
    outer.flexBasis ??= 0;
  }
  if ('flexGrow' in outer || 'flexBasis' in outer || 'flex' in outer) {
    outer.minHeight = typeof flat.height === 'number' ? flat.height : BUTTON_HEIGHT;
  }
  return {
    outer: Object.keys(outer).length ? (outer as ViewStyle) : undefined,
    inner: inner as ViewStyle,
  };
}
