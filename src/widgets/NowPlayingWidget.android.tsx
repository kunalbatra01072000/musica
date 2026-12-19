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
  weight,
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
  return (
    <Row
      verticalAlignment="center"
      modifiers={[fillMaxSize(), background(bg), cornerRadius(24), paddingAll(12), openURL('musica://')]}
    >
      {props.artwork ? (
        <Image source={{ uri: props.artwork }} contentScale="crop" modifiers={[size(84, 84), cornerRadius(16)]} />
      ) : (
        <Box contentAlignment="center" modifiers={[size(84, 84), cornerRadius(16), background(accent)]}>
          <Text color="#FFFFFF" style={{ fontSize: 30 }}>
            ♪
          </Text>
        </Box>
      )}
      <Spacer modifiers={[width(12)]} />
      <Column modifiers={[weight(1)]}>
        <Text color={fg} maxLines={1} style={{ fontSize: 15, fontWeight: 'bold' }}>
          {props.hasTrack ? props.title : 'musica'}
        </Text>
        <Text color={sub} maxLines={1} style={{ fontSize: 13 }}>
          {props.hasTrack ? props.artist : 'Tap to open'}
        </Text>
        <Spacer modifiers={[height(6)]} />
        <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
          <Button
            {...({ target: 'previous' } as object)}
            colors={{ containerColor: chip, contentColor: fg }}
            onClick={() => props}
          >
            <Text color={fg}>⏮</Text>
          </Button>
          <Spacer modifiers={[width(6)]} />
          <Button
            {...({ target: 'toggle' } as object)}
            colors={{ containerColor: accent, contentColor: '#FFFFFF' }}
            onClick={() => ({ ...props, playing: !props.playing })}
          >
            <Text color="#FFFFFF">{props.playing ? '⏸' : '▶'}</Text>
          </Button>
          <Spacer modifiers={[width(6)]} />
          <Button
            {...({ target: 'next' } as object)}
            colors={{ containerColor: chip, contentColor: fg }}
            onClick={() => props}
          >
            <Text color={fg}>⏭</Text>
          </Button>
        </Row>
      </Column>
    </Row>
  );
};

export default createWidget<NowPlayingProps>('NowPlaying', NowPlayingWidget, {
  title: '',
  artist: '',
  artwork: null,
  playing: false,
  hasTrack: false,
});
