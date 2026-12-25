import { requireNativeView } from 'expo';
import type { ComponentType } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { MusicaMedia } from '../../native/media';

type NativeProps = {
  color?: string;
  activeColor?: string;
  style?: object;
  accessibilityLabel?: string;
};

/**
 * The native AirPlay button (musica-media, iOS), or null elsewhere and in builds without it. The
 * view ships in the same build as enableLongFormAudio, so an older build never registers it.
 */
const Native: ComponentType<NativeProps> | null =
  Platform.OS === 'ios' && typeof MusicaMedia?.enableLongFormAudio === 'function'
    ? requireNativeView<NativeProps>('MusicaMedia')
    : null;

/**
 * AirPlay: opens the system route menu (Apple TV, AirPlay TVs and speakers, Bluetooth, iPhone).
 * iOS only; renders nothing elsewhere and in builds without it.
 */
export function AirPlayButton({ color, activeColor }: { color: string; activeColor?: string }) {
  if (!Native) return null;
  return (
    <View style={styles.box}>
      <Native
        color={color}
        activeColor={activeColor ?? color}
        style={styles.fill}
        accessibilityLabel="AirPlay"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Same footprint as IconButton (22 pt icon + 18).
  box: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  fill: { width: 40, height: 40 },
});
