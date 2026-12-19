import { Box, Button, Column, Image, Row, Spacer, Text } from '@expo/ui/jetpack-compose';
import {
  background,
  cornerRadius,
  fillMaxSize,
  fillMaxWidth,
  height,
  openURL,
  paddingAll,
  size,
  width,
} from '@expo/ui/jetpack-compose/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

import type { NowPlayingProps } from './types';

// Runs in the widget's own runtime: everything it uses must be inside the function.
// Buttons carry an explicit `target` the app listens for (src/widgets/sync.ts).
const NowPlayingWidget = (props: NowPlayingProps, env: WidgetEnvironment) => {
  'widget';
  const dark = env.colorScheme !== 'light';
  const bg = dark ? '#15151B' : '#FFFFFF';
  const fg = dark ? '#F4F4F6' : '#0D0D12';
  const sub = dark ? '#9A9AA6' : '#6A6A75';
  const accent = dark ? '#8E7BFF' : '#6B4EFF';
  const chip = dark ? '#26262F' : '#EEEDF5';
  // U+FE0E keeps media symbols as text glyphs; ⏸ has no text form on Android, so ❚❚ stands in.
  const glyph = (s: string) => `${s}\uFE0E`;
  // Glance (the widget renderer) has no weight(): fixed sizes, centred.
  return (
    <Column
      verticalAlignment="center"
      modifiers={[fillMaxSize(), background(bg), cornerRadius(24), paddingAll(16), openURL('musica://')]}
    >
      <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
        {props.artwork ? (
          <Image source={{ uri: props.artwork }} contentScale="crop" modifiers={[size(64, 64), cornerRadius(14)]} />
        ) : (
          <Box contentAlignment="center" modifiers={[size(64, 64), cornerRadius(14), background(accent)]}>
            <Text color="#FFFFFF" style={{ fontSize: 26 }}>
              {glyph('♪')}
            </Text>
          </Box>
        )}
        <Spacer modifiers={[width(14)]} />
        <Column>
          <Text color={fg} maxLines={1} style={{ fontSize: 17, fontWeight: 'bold' }}>
            {props.hasTrack ? props.title : 'musica'}
          </Text>
          <Text color={sub} maxLines={1} style={{ fontSize: 14 }}>
            {props.hasTrack ? props.artist : 'Tap to open'}
          </Text>
        </Column>
      </Row>
      <Spacer modifiers={[height(14)]} />
      <Row horizontalAlignment="center" verticalAlignment="center" modifiers={[fillMaxWidth()]}>
        <Button
          {...({ target: 'previous' } as object)}
          colors={{ containerColor: chip, contentColor: fg }}
          modifiers={[size(76, 48)]}
          onClick={() => props}
        >
          <Text color={fg} style={{ fontSize: 16 }}>
            {glyph('⏮')}
          </Text>
        </Button>
        <Spacer modifiers={[width(12)]} />
        <Button
          {...({ target: 'toggle' } as object)}
          colors={{ containerColor: accent, contentColor: '#FFFFFF' }}
          modifiers={[size(96, 48)]}
          onClick={() => ({ ...props, playing: !props.playing })}
        >
          <Text color="#FFFFFF" style={{ fontSize: 16, fontWeight: 'bold' }}>
            {props.playing ? '❚❚' : glyph('▶')}
          </Text>
        </Button>
        <Spacer modifiers={[width(12)]} />
        <Button
          {...({ target: 'next' } as object)}
          colors={{ containerColor: chip, contentColor: fg }}
          modifiers={[size(76, 48)]}
          onClick={() => props}
        >
          <Text color={fg} style={{ fontSize: 16 }}>
            {glyph('⏭')}
          </Text>
        </Button>
      </Row>
    </Column>
  );};

export default createWidget<NowPlayingProps>('NowPlaying', NowPlayingWidget, {
  title: '',
  artist: '',
  artwork: null,
  playing: false,
  hasTrack: false,
});
