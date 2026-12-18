import * as SystemUI from 'expo-system-ui';
import { createContext, type PropsWithChildren, useContext, useEffect, useMemo, useState } from 'react';
import { useColorScheme } from 'react-native';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { type Colors, dark, light, type ThemeMode } from './tokens';

interface ThemeCtx {
  colors: Colors;
  isDark: boolean;
  mode: ThemeMode;
  setMode(m: ThemeMode): void;
}

const Ctx = createContext<ThemeCtx>({ colors: dark, isDark: true, mode: 'system', setMode: () => {} });

export function AppThemeProvider({ children }: PropsWithChildren) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('system');

  useEffect(() => {
    void openDb()
      .then((db) => getSetting<ThemeMode>(db, 'theme', 'system'))
      .then(setModeState)
      .catch(() => {});
  }, []);

  const isDark = mode === 'system' ? system !== 'light' : mode === 'dark';
  const colors = isDark ? dark : light;

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.bg);
  }, [colors.bg]);

  const value = useMemo<ThemeCtx>(
    () => ({
      colors,
      isDark,
      mode,
      setMode: (m) => {
        setModeState(m);
        void openDb().then((db) => setSetting(db, 'theme', m));
      },
    }),
    [colors, isDark, mode],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);
