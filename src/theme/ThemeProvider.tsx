import * as SystemUI from 'expo-system-ui';
import { createContext, type PropsWithChildren, useContext, useEffect, useMemo } from 'react';
import { useColorScheme } from 'react-native';

import { type Colors, dark, light } from './tokens';

interface ThemeCtx {
  colors: Colors;
  isDark: boolean;
}

const Ctx = createContext<ThemeCtx>({ colors: dark, isDark: true });

/** Light or dark, following the phone's appearance. */
export function AppThemeProvider({ children }: PropsWithChildren) {
  const system = useColorScheme();
  const isDark = system !== 'light';
  const colors = isDark ? dark : light;

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.bg);
  }, [colors.bg]);

  const value = useMemo<ThemeCtx>(() => ({ colors, isDark }), [colors, isDark]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);