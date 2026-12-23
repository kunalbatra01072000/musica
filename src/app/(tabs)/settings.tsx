import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { exportBackup, pickAndRestore } from '@/backup/backup';
import { countPendingSuggestions } from '@/db/repos/analysis';
import { useQuery } from '@/hooks/useQuery';
import { pickAudioFiles, pickFolder, pickLyricsFiles } from '@/import/sources';
import { refreshAutoLyrics, setAutoLyrics, useAutoLyrics } from '@/lyrics/auto';
import { enableStudio } from '@/studio/enable';
import { setStudioMode, useStudio } from '@/studio/model';
import {
  deleteModels,
  type HindiScript,
  hindiScript,
  installedModel,
  setHindiScript,
  WHISPER_MODELS,
} from '@/lyrics/generate';
import { withSpeechModel } from '@/lyrics/generateFlow';
import { refreshAnalysisProgress, useAnalysis } from '@/ml/queue';
import { lookUpAgain, refreshEnrich, setEnrich, useEnrich } from '@/online/enrich';
import { setOnline, useOnline } from '@/online/settings';
import { CROSSFADE_OPTIONS, fmtRate, SPEEDS } from '@/player/crossfade';
import { loadPlayerPrefs, setCrossfade, setRate, setSmartShuffle } from '@/player/engine';
import { usePlayer } from '@/player/store';
import { toast, useToast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type ThemeMode } from '@/theme/tokens';
import { Card, Divider, haptic, type IconName, plural, Txt } from '@/ui/primitives';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { confirm, showActions } from '@/ui/sheets';

const fmtBytes = (n: number) =>
  n > 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n > 1e6
      ? `${Math.round(n / 1e6)} MB`
      : `${Math.round(n / 1e3)} KB`;

function Row({
  icon,
  color,
  title,
  subtitle,
  value,
  onPress,
  right,
}: {
  icon: IconName;
  color: string;
  title: string;
  /** A line under the title explaining what it does. */
  subtitle?: string;
  value?: string;
  onPress?: () => void;
  right?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
      accessibilityRole={onPress ? 'button' : undefined}
    >
      <View style={[styles.icon, { backgroundColor: color }]}>
        <Ionicons name={icon} size={16} color="#fff" />
      </View>
      <View style={{ flex: 1 }}>
        <Txt variant="body">{title}</Txt>
        {subtitle && (
          <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0 }}>
            {subtitle}
          </Txt>
        )}
      </View>
      {value && (
        <Txt variant="callout" tone="secondary">
          {value}
        </Txt>
      )}
      {right}
      {onPress && !right && <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />}
    </Pressable>
  );
}

function PlaybackSection() {
  const crossfade = usePlayer((s) => s.crossfade);
  const rate = usePlayer((s) => s.rate);
  useEffect(() => {
    void loadPlayerPrefs();
  }, []);
  return (
    <Card>
      <Row
        icon="git-merge"
        color="#E5484D"
        title="Crossfade"
        value={crossfade ? `${crossfade} s` : 'Off'}
        onPress={() =>
          showActions({
            title: 'Crossfade',
            subtitle: 'Blends songs together. Albums played in order stay gapless.',
            actions: CROSSFADE_OPTIONS.map((s) => ({
              label: s ? `${s} seconds` : 'Off',
              icon: s ? 'git-merge-outline' : 'remove-circle-outline',
              selected: s === crossfade,
              onPress: () => setCrossfade(s),
            })),
          })
        }
      />
      <Divider inset={56} />
      <Row
        icon="book"
        color="#F76B15"
        title="Audiobook speed"
        value={fmtRate(rate)}
        onPress={() =>
          showActions({
            title: 'Audiobook speed',
            subtitle: 'For long tracks and audiobooks; music always plays at 1×',
            actions: SPEEDS.map((r) => ({
              label: fmtRate(r),
              icon: 'speedometer-outline',
              selected: Math.abs(r - rate) < 0.01,
              onPress: () => setRate(r),
            })),
          })
        }
      />
    </Card>
  );
}

function SmartSection() {
  const { colors } = useTheme();
  const smart = usePlayer((s) => s.smartShuffle);
  const { running, done, failed, total, auto } = useAnalysis();
  const { data: pending } = useQuery((db) => countPendingSuggestions(db));
  const [model, setModel] = useState(installedModel);
  const [script, setScript] = useState<HindiScript>('roman');
  useEffect(() => {
    void hindiScript().then(setScript);
  }, []);
  const autoLyrics = useAutoLyrics();
  useEffect(() => {
    void refreshAnalysisProgress();
    void refreshAutoLyrics();
  }, []);
  const lyricsStatus = !autoLyrics.enabled
    ? undefined
    : autoLyrics.running && autoLyrics.left
      ? `${autoLyrics.left} to go`
      : autoLyrics.left
        ? 'Paused'
        : 'Up to date';
  const analysis = running
    ? `${Math.round((done / Math.max(1, total)) * 100)}%`
    : total && done + failed >= total
      ? pending
        ? `${pending} to review`
        : 'Up to date'
      : auto
        ? 'Paused'
        : 'Off';
  return (
    <Card>
      <Row
        icon="pricetags"
        color="#12A594"
        title="Genres & moods"
        value={analysis}
        onPress={() => router.push('/suggestions')}
      />
      <Divider inset={56} />
      <Row
        icon="shuffle"
        color="#6B4EFF"
        title="Smart shuffle"
        subtitle="Shuffle flows between similar-sounding songs and avoids the same artist twice in a row"
        right={
          <Switch
            value={smart}
            onValueChange={(v) => {
              haptic.tap();
              setSmartShuffle(v);
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Smart shuffle"
          />
        }
      />
      <Divider inset={56} />
      <Row
        icon="musical-notes"
        color="#D6409F"
        title="Lyrics for every song"
        value={lyricsStatus}
        right={
          <Switch
            value={autoLyrics.enabled}
            onValueChange={(v) => {
              haptic.tap();
              if (!v) return void setAutoLyrics(false);
              withSpeechModel(async () => {
                setModel(installedModel());
                await setAutoLyrics(true);
              });
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Generate lyrics for every song"
          />
        }
      />
      <Divider inset={56} />
      <Row
        icon="mic"
        color="#D6409F"
        title="Speech model"
        value={model ? `${WHISPER_MODELS[model].label} · ${WHISPER_MODELS[model].mb} MB` : 'Not downloaded'}
        onPress={
          model
            ? () =>
                confirm({
                  title: 'Delete the speech model?',
                  message: 'Frees space. It downloads again the next time you generate lyrics.',
                  confirm: 'Delete',
                  destructive: true,
                  onConfirm: () => {
                    void setAutoLyrics(false);
                    deleteModels();
                    setModel(null);
                  },
                })
            : undefined
        }
      />
      <Divider inset={56} />
      <Row
        icon="language"
        color="#D6409F"
        title="Hindi lyrics"
        value={script === 'roman' ? 'Roman' : 'Devanagari'}
        onPress={() =>
          showActions({
            title: 'Hindi lyrics',
            subtitle: 'How lyrics written for Hindi and Hinglish songs are spelled. Applies to new lyrics.',
            actions: (['roman', 'devanagari'] as const).map((s) => ({
              label: s === 'roman' ? 'Roman (Tum hi ho)' : 'Devanagari (\u0924\u0941\u092e \u0939\u0940 \u0939\u094b)',
              icon: 'text-outline' as const,
              selected: s === script,
              onPress: () => {
                setScript(s);
                void setHindiScript(s);
              },
            })),
          })
        }
      />
    </Card>
  );
}

function StudioSection() {
  const { colors } = useTheme();
  const enabled = useStudio((st) => st.enabled);
  return (
    <Card>
      <Row
        icon="mic"
        color="#FF3B30"
        title="Studio mode"
        right={
          <Switch
            value={enabled}
            onValueChange={(v) => {
              haptic.tap();
              if (v) enableStudio();
              else void setStudioMode(false);
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Studio mode"
          />
        }
      />
      {enabled && (
        <>
          <Divider inset={56} />
          <Row icon="albums" color="#D6409F" title="Studio" onPress={() => router.push('/studio')} />
        </>
      )}
    </Card>
  );
}

function InternetSection() {
  const { colors } = useTheme();
  const online = useOnline((s) => s.enabled);
  const enrich = useEnrich();
  useEffect(() => {
    void refreshEnrich();
  }, []);
  return (
    <>
      <Card>
        <Row
          icon="globe"
          color="#3E63DD"
          title="Internet lookups"
          right={
            <Switch
              value={online}
              onValueChange={(v) => {
                haptic.tap();
                void setOnline(v);
              }}
              trackColor={{ true: colors.accent }}
              thumbColor="#FFFFFF"
              accessibilityLabel="Allow internet lookups"
            />
          }
        />
        {online && (
          <>
            <Divider inset={56} />
            <Row
              icon="sparkles"
              color="#30A46C"
              title="Fill in missing info"
              subtitle={
                !enrich.enabled
                  ? 'Genres, moods and album years from free music services'
                  : enrich.total
                    ? `${enrich.running ? 'Looking up' : 'Looked up'} ${enrich.done} of ${enrich.total} songs · ${enrich.found} found`
                    : 'Genres, moods and album years from free music services'
              }
              right={
                <Switch
                  value={enrich.enabled}
                  onValueChange={(v) => {
                    haptic.tap();
                    void setEnrich(v);
                  }}
                  trackColor={{ true: colors.accent }}
                  thumbColor="#FFFFFF"
                  accessibilityLabel="Fill in missing info from the internet"
                />
              }
            />
            {enrich.enabled && !enrich.running && enrich.done > enrich.found && (
              <>
                <Divider inset={56} />
                <Row
                  icon="refresh"
                  color="#30A46C"
                  title="Look up again"
                  subtitle={`${enrich.done - enrich.found} songs weren’t found; services keep adding music`}
                  onPress={() => void lookUpAgain()}
                />
              </>
            )}
            <Divider inset={56} />
            <Row
              icon="image"
              color="#F76B15"
              title="Find missing covers"
              onPress={() => router.push('/health/artwork')}
            />
          </>
        )}
      </Card>
      <Txt variant="subhead" tone="tertiary" style={styles.note}>
        Finds album covers (iTunes, Cover Art Archive) and fills in genres, moods and album years
        your songs don’t have (ReccoBeats, MusicBrainz, iTunes), so your phone doesn’t have to work
        them out. Your tags and edits are never changed. Song, album and artist names are sent;
        your music never leaves your phone.
      </Txt>
    </>
  );
}

function ThemePicker() {
  const { mode, setMode, colors } = useTheme();
  const opts: { key: ThemeMode; label: string; icon: IconName }[] = [
    { key: 'system', label: 'Auto', icon: 'phone-portrait-outline' },
    { key: 'light', label: 'Light', icon: 'sunny-outline' },
    { key: 'dark', label: 'Dark', icon: 'moon-outline' },
  ];
  return (
    <View style={[styles.segment, { backgroundColor: colors.fill }]}>
      {opts.map((o) => {
        const active = mode === o.key;
        return (
          <Pressable
            key={o.key}
            onPress={() => {
              haptic.tap();
              setMode(o.key);
            }}
            style={[
              styles.segItem,
              active && { backgroundColor: colors.elevated, shadowOpacity: 0.12 },
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Ionicons name={o.icon} size={16} color={active ? colors.text : colors.textSecondary} />
            <Txt
              variant="subhead"
              tone={active ? 'primary' : 'secondary'}
              style={{ fontWeight: '600' }}
            >
              {o.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

async function runExport(includeAudio: boolean) {
  const t = useToast.getState();
  const id = t.show({ message: 'Preparing backup…', icon: 'archive', progress: 0, sticky: true });
  try {
    await exportBackup(includeAudio, (f) => useToast.getState().update(id, { progress: f }));
    useToast.getState().hide(id);
  } catch (e) {
    useToast.getState().hide(id);
    toast(`Backup failed: ${(e as Error).message}`, 'alert-circle');
  }
}

function startRestore() {
  confirm({
    title: 'Restore backup?',
    message: 'Replaces your current library and playlists.',
    confirm: 'Choose backup',
    destructive: true,
    onConfirm: async () => {
      const id = useToast
        .getState()
        .show({ message: 'Restoring…', icon: 'refresh', progress: 0, sticky: true });
      try {
        const res = await pickAndRestore((f) => useToast.getState().update(id, { progress: f }));
        useToast.getState().hide(id);
        if (res)
          toast(
            `Restored ${plural(res.tracks, 'song')}${res.missing ? ` · ${res.missing} missing files skipped` : ''}`,
            'checkmark-circle',
          );
      } catch (e) {
        useToast.getState().hide(id);
        toast(`Restore failed: ${(e as Error).message}`, 'alert-circle');
      }
    },
  });
}

export default function Settings() {
  const pad = useBottomPad();
  const { data: stats } = useQuery((db) =>
    db.get<{ n: number; size: number; dur: number }>(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size, COALESCE(SUM(duration), 0) AS dur FROM tracks',
    ),
  );
  const total = stats?.dur ?? 0;
  const length = total >= 3600 ? `${Math.round(total / 3600)} hr` : `${Math.round(total / 60)} min`;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <ScreenHeader title="Settings" />
      <View style={styles.body}>
        <Txt variant="caption" tone="secondary" style={styles.label}>
          APPEARANCE
        </Txt>
        <ThemePicker />

        <Txt variant="caption" tone="secondary" style={styles.label}>
          PLAYBACK
        </Txt>
        <PlaybackSection />
        {Platform.OS === 'ios' && (
          <Card style={{ marginTop: space.md }}>
            <Row icon="mic" color="#E5484D" title="Siri" onPress={() => router.push('/siri')} />
          </Card>
        )}

        <Txt variant="caption" tone="secondary" style={styles.label}>
          STUDIO
        </Txt>
        <StudioSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          Sing along to your songs: karaoke with the singer removed, pitch scoring and recording.
        </Txt>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          INSIGHTS
        </Txt>
        <Card>
          <Row
            icon="stats-chart"
            color="#6B4EFF"
            title="Listening stats"
            onPress={() => router.push('/stats')}
          />
          <Divider inset={56} />
          <Row
            icon="medkit"
            color="#12A594"
            title="Library health"
            onPress={() => router.push('/health')}
          />
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          SMART FEATURES
        </Txt>
        <SmartSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          Your music is analysed on this phone to find genres and moods, and to power radios and smart shuffle.
        </Txt>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          LIBRARY
        </Txt>
        <Card>
          <Row
            icon="musical-notes"
            color="#6B4EFF"
            title="Songs"
            value={stats ? plural(stats.n, 'song') : '—'}
          />
          <Divider inset={56} />
          <Row
            icon="server"
            color="#3E63DD"
            title="Storage"
            value={stats ? `${fmtBytes(stats.size)} · ${length}` : '—'}
          />
          <Divider inset={56} />
          <Row
            icon="document"
            color="#12A594"
            title="Import files"
            onPress={() => void pickAudioFiles()}
          />
          <Divider inset={56} />
          <Row
            icon="folder-open"
            color="#F76B15"
            title="Import folder"
            onPress={() => void pickFolder()}
          />
          <Divider inset={56} />
          <Row
            icon="laptop"
            color="#3E63DD"
            title="Wi‑Fi transfer"
            onPress={() => router.push('/transfer')}
          />
          <Divider inset={56} />
          <Row
            icon="document-text"
            color="#D6409F"
            title="Import lyrics"
            onPress={() => void pickLyricsFiles()}
          />
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          INTERNET
        </Txt>
        <InternetSection />

        <Txt variant="caption" tone="secondary" style={styles.label}>
          BACKUP
        </Txt>
        <Card>
          <Row
            icon="archive"
            color="#30A46C"
            title="Export"
            onPress={() =>
              showActions({
                title: 'Export backup',
                actions: [
                  {
                    label: 'Library only',
                    icon: 'albums-outline',
                    onPress: () => void runExport(false),
                  },
                  {
                    label: 'Library + music files',
                    icon: 'musical-notes-outline',
                    onPress: () => void runExport(true),
                  },
                ],
              })
            }
          />
          <Divider inset={56} />
          <Row icon="refresh" color="#8E4EC6" title="Restore" onPress={startRestore} />
        </Card>

        <Txt variant="caption" tone="tertiary" style={styles.footer}>
          musica {Constants.expoConfig?.version ?? ''} · Your music stays on this device
        </Txt>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter },
  label: { marginTop: space.xxl, marginBottom: space.sm, marginLeft: space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    height: 52,
  },
  icon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segment: { flexDirection: 'row', borderRadius: radius.lg, padding: 4 },
  segItem: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    height: 38,
    borderRadius: radius.md,
    shadowColor: '#000',
    shadowOpacity: 0,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  footer: { textAlign: 'center', marginTop: space.xxxl, letterSpacing: 0 },
  note: { marginTop: space.sm, marginHorizontal: space.xs, lineHeight: 18 },
});
