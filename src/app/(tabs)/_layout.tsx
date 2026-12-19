import { Ionicons } from '@expo/vector-icons';
import { Tabs, type BottomTabBarProps } from 'expo-router/js-tabs';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, withSpring } from 'react-native-reanimated';

import { useTheme } from '@/theme/ThemeProvider';
import { layout, motion } from '@/theme/tokens';
import { Glass, haptic, type IconName, Txt } from '@/ui/primitives';

const ICONS: Record<string, [IconName, IconName]> = {
  index: ['home', 'home-outline'],
  library: ['albums', 'albums-outline'],
  search: ['search', 'search-outline'],
  playlists: ['musical-notes', 'musical-notes-outline'],
  settings: ['settings', 'settings-outline'],
};

function TabBar({ state, descriptors, navigateToTab, insets }: BottomTabBarProps) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.bar,
        { paddingBottom: insets.bottom, height: layout.tabBarHeight + insets.bottom },
      ]}
    >
      <Glass intensity={90} style={StyleSheet.absoluteFill} />
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: colors.tabBar,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: colors.separator,
          },
        ]}
      />
      {state.routes.map((route, i) => {
        const focused = state.index === i;
        const title = (descriptors[route.key]?.options.title as string | undefined) ?? route.name;
        const [on, off] = ICONS[route.name] ?? ['ellipse', 'ellipse-outline'];
        return (
          <Pressable
            key={route.key}
            style={styles.item}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={title}
            onPress={() => {
              if (!focused) haptic.tap();
              navigateToTab(route.key);
            }}
          >
            <TabIcon
              name={focused ? on : off}
              focused={focused}
              color={focused ? colors.accent : colors.textSecondary}
            />
            <Txt
              variant="caption"
              style={{ color: focused ? colors.accent : colors.textSecondary, letterSpacing: 0 }}
            >
              {title}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

function TabIcon({ name, focused, color }: { name: IconName; focused: boolean; color: string }) {
  const s = useAnimatedStyle(() => ({
    transform: [{ scale: withSpring(focused ? 1.08 : 1, motion.spring) }],
  }));
  return (
    <Animated.View style={s}>
      <Ionicons name={name} size={23} color={color} />
    </Animated.View>
  );
}

export default function TabsLayout() {
  const { colors } = useTheme();
  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.bg },
        animation: 'fade',
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="library" options={{ title: 'Library' }} />
      <Tabs.Screen name="search" options={{ title: 'Search' }} />
      <Tabs.Screen name="playlists" options={{ title: 'Playlists' }} />
      <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    overflow: 'hidden',
  },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2, paddingTop: 6 },
});
