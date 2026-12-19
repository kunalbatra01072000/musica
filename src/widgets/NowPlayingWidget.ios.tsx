import { Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import {
  clipShape,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  widgetURL,
} from '@expo/ui/swift-ui/modifiers';
import { createWidget, type WidgetEnvironment } from 'expo-widgets';

import type { NowPlayingProps } from './types';

// Runs in the widget's own runtime: everything it uses must be inside the function.
const NowPlayingWidget = (props: NowPlayingProps, env: WidgetEnvironment) => {
  'widget';
  const dark = env.colorScheme !== 'light';
  const bg = dark ? '#15151B' : '#FFFFFF';
  const fg = dark ? '#F4F4F6' : '#0D0D12';
  const sub = dark ? '#9A9AA6' : '#6A6A75';
  const accent = dark ? '#8E7BFF' : '#6B4EFF';
  return (
    <HStack spacing={12} modifiers={[containerBackground(bg, 'widget'), widgetURL('musica://')]}>
      {props.artwork ? (
        <Image uiImage={props.artwork} modifiers={[frame({ width: 72, height: 72 }), clipShape('roundedRectangle', 14)]} />
      ) : (
        <Image systemName="music.note" size={30} color={accent} modifiers={[frame({ width: 72, height: 72 })]} />
      )}
      <VStack alignment="leading" spacing={4}>
        <Text modifiers={[font({ size: 15, weight: 'bold' }), foregroundStyle(fg)]}>
          {props.hasTrack ? props.title : 'musica'}
        </Text>
        <Text modifiers={[font({ size: 13 }), foregroundStyle(sub)]}>
          {props.hasTrack ? props.artist : 'Tap to open'}
        </Text>
        <HStack spacing={14}>
          <Button target="previous" systemImage="backward.fill" onPress={() => props} />
          <Button
            target="toggle"
            systemImage={props.playing ? 'pause.fill' : 'play.fill'}
            onPress={() => ({ ...props, playing: !props.playing })}
          />
          <Button target="next" systemImage="forward.fill" onPress={() => props} />
        </HStack>
      </VStack>
      <Spacer />
    </HStack>
  );
};

export default createWidget<NowPlayingProps>('NowPlaying', NowPlayingWidget, {
  title: '',
  artist: '',
  artwork: null,
  playing: false,
  hasTrack: false,
});
