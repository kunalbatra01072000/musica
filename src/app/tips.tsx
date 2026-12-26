import { Ionicons } from '@expo/vector-icons';
import { ScrollView, StyleSheet, View } from 'react-native';

import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Button, Card, Divider, type IconName, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { toast } from '@/store/toast';
import { resetTips } from '@/ui/tips';

const SECTIONS: { title: string; items: { icon: IconName; text: string }[] }[] = [
  {
    title: 'Songs',
    items: [
      { icon: 'arrow-back', text: 'Swipe a song left: play it next' },
      { icon: 'arrow-forward', text: 'Swipe a song right: love it (again to unlove)' },
      { icon: 'hand-left-outline', text: 'Hold a song in Songs: select several' },
      { icon: 'move-outline', text: 'Hold and drag songs onto an album or playlist in the tray' },
      { icon: 'reorder-three', text: 'Drag the handle in a playlist or the queue to reorder' },
    ],
  },
  {
    title: 'Albums and playlists',
    items: [
      {
        icon: 'albums-outline',
        text: 'Hold one and drop it on the player: play next or add to queue',
      },
      { icon: 'pin-outline', text: 'Pin artists and albums from their ⋯ menu to keep them on top' },
    ],
  },
  {
    title: 'Player',
    items: [
      {
        icon: 'swap-horizontal',
        text: 'Swipe the mini player or the cover: next or previous song',
      },
      { icon: 'chevron-down', text: 'Swipe the player down to close it' },
      { icon: 'heart-outline', text: 'Hold the heart: rate the song' },
      {
        icon: 'pricetag-outline',
        text: 'Tap the genre, mood or star pills under the title to change them',
      },
      { icon: 'chatbubble-ellipses-outline', text: 'Tap a synced lyric line to jump there' },
      { icon: 'moon-outline', text: 'The moon sets a sleep timer' },
    ],
  },
  {
    title: 'Voice',
    items: [
      { icon: 'mic-outline', text: 'Tap the mic and say what to play, in English or Hinglish' },
      { icon: 'keypad-outline', text: 'Hold the mic to type a command instead' },
      { icon: 'chatbox-ellipses-outline', text: 'Say “help” to hear what you can ask' },
    ],
  },
  {
    title: 'Karaoke (Studio)',
    items: [
      { icon: 'reorder-two-outline', text: 'Hold a lyric line: start or end the recording there' },
      { icon: 'play-skip-forward-outline', text: '“Skip intro” jumps to the singing' },
    ],
  },
];

/** Every gesture without a button, in one place. */
export default function Tips() {
  const pad = useBottomPad();
  const { colors } = useTheme();
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader title="Tips & gestures" subtitle="Things you can do that have no button" />
      <View style={styles.body}>
        {SECTIONS.map((s) => (
          <View key={s.title} style={{ gap: space.sm }}>
            <Txt variant="caption" tone="secondary" style={styles.label}>
              {s.title.toUpperCase()}
            </Txt>
            <Card>
              {s.items.map((it, i) => (
                <View key={it.text}>
                  {i > 0 && <Divider inset={56} />}
                  <View style={styles.row}>
                    <View style={[styles.icon, { backgroundColor: colors.accentSoft }]}>
                      <Ionicons name={it.icon} size={16} color={colors.accent} />
                    </View>
                    <Txt variant="body" style={{ flex: 1 }}>
                      {it.text}
                    </Txt>
                  </View>
                </View>
              ))}
            </Card>
          </View>
        ))}
        <Button
          title="Show tips again"
          icon="bulb-outline"
          kind="secondary"
          style={{ marginTop: space.lg }}
          onPress={() => {
            resetTips();
            toast('Tips will show again', 'bulb');
          }}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.lg },
  label: { marginLeft: space.xs, marginTop: space.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  icon: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
