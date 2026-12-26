import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { exportBackup, pickAndRestore } from '@/backup/backup';
import { countPendingSuggestions } from '@/db/repos/analysis';
import { useQuery } from '@/hooks/useQuery';
import { pickAudioFiles, pickFolder, pickLyricsFiles } from '@/import/sources';
import { refreshAutoLyrics, setAutoLyrics, startAutoLyrics, useAutoLyrics } from '@/lyrics/auto';
import { enableStudio } from '@/studio/enable';
import { setStudioMode, useStudio } from '@/studio/model';
import {
  deleteModels,
  deleteVoiceModel,
  downloadVoiceModel,
  installedModel,
  VOICE_MODEL,
  voiceModelInstalled,
  WHISPER_MODELS,
} from '@/lyrics/generate';
import { withSpeechModel } from '@/lyrics/generateFlow';
import { refreshAnalysisProgress, useAnalysis } from '@/ml/queue';
import { lookUpAgain, refreshEnrich, setEnrich, useEnrich } from '@/online/enrich';
import { setOnline, useOnline } from '@/online/settings';
import { CROSSFADE_OPTIONS, fmtRate, SPEEDS } from '@/player/crossfade';
import { loadPlayerPrefs, setAutoplay, setCrossfade, setRate, setSmartShuffle } from '@/player/engine';
import { setLevelMode, useLeveling } from '@/player/leveling';
import type { LevelMode } from '@/player/loudness';

import { usePlayer } from '@/player/store';
import { REMIX_LENGTHS, type RemixLength } from '@/remix/length';
import { loadRemixLengths, setRemixLength, setWeeklyAuto, useRemixLengths } from '@/remix/settings';
import { toast, useToast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { Card, Divider, haptic, type IconName, plural, Txt } from '@/ui/primitives';
import { useHideMicOnScroll } from '@/ui/chrome';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { confirm, showActions } from '@/ui/sheets';
import { offlineRecognizer } from '@/native/speech';
import { aliasCount, forgetAliases } from '@/voice/aliases';
import { loadVoicePrefs, setSpoken, useVoicePrefs } from '@/voice/prefs';
import { canSpeak } from '@/voice/speak';

const LEVEL_LABEL: Record<LevelMode, string> = { off: 'Off', song: 'By song', album: 'By album' };

const fmtBytes = (n: number) =>
  n > 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n > 1e6
      ? `${Math.round(n / 1e6)} MB`
      : `${Math.round(n / 1e3)} KB`;

/** Explains a setting in a sheet (the ⓘ next to its name). */
const explain = (title: string, text: string) =>
  showActions({
    title,
    subtitle: text,
    actions: [{ label: 'Got it', icon: 'checkmark', onPress: () => {} }],
  });

function Row({
  icon,
  color,
  title,
  subtitle,
  info,
  value,
  onPress,
  right,
}: {
  icon: IconName;
  color: string;
  title: string;
  /** A short status line under the title. */
  subtitle?: string;
  /** What the setting does, behind an ⓘ next to the title. */
  info?: string;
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
        <View style={styles.titleRow}>
          <Txt variant="body" numberOfLines={1} style={{ flexShrink: 1 }}>
            {title}
          </Txt>
          {info && (
            <Pressable
              onPress={() => {
                haptic.tap();
                explain(title, info);
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={`About ${title}`}
            >
              <Ionicons name="information-circle-outline" size={18} color={colors.textTertiary} />
            </Pressable>
          )}
        </View>
        {subtitle && (
          <Txt variant="caption" tone="secondary" numberOfLines={2} style={{ letterSpacing: 0 }}>
            {subtitle}
          </Txt>
        )}
      </View>
      {value && (
        <Txt variant="callout" tone="secondary" numberOfLines={1}>
          {value}
        </Txt>
      )}
      {right}
      {onPress && !right && (
        <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
      )}
    </Pressable>
  );
}

function PlaybackSection() {
  const { colors } = useTheme();
  const crossfade = usePlayer((s) => s.crossfade);
  const rate = usePlayer((s) => s.rate);
  const autoplay = usePlayer((s) => s.autoplay);
  const levelMode = useLeveling((s) => s.mode);
  const levelLeft = useLeveling((s) => s.left);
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
      <Divider inset={56} />
      <Row
        icon="volume-medium"
        color="#3E63DD"
        title="Even out volume"
        info="Plays loud songs a little quieter so every song sounds about as loud. By album keeps an album's own ups and downs. Uses ReplayGain tags when a file has them; otherwise musica measures a few seconds of each song on this phone."
        subtitle={levelLeft ? `Measuring ${plural(levelLeft, 'song')}…` : undefined}
        value={LEVEL_LABEL[levelMode]}
        onPress={() =>
          showActions({
            title: 'Even out volume',
            subtitle: 'Songs from different places can be much louder than others.',
            actions: (['off', 'song', 'album'] as const).map((m) => ({
              label: LEVEL_LABEL[m],
              icon: m === 'off' ? 'remove-circle-outline' : m === 'song' ? 'musical-note-outline' : 'disc-outline',
              selected: m === levelMode,
              onPress: () => void setLevelMode(m),
            })),
          })
        }
      />
      <Divider inset={56} />
      <Row
        icon="infinite"
        color="#12A594"
        title="Autoplay"
        info="When the queue ends, musica keeps playing songs like the last ones (from your library)."
        right={
          <Switch
            value={autoplay}
            onValueChange={(v) => {
              haptic.tap();
              setAutoplay(v);
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Autoplay"
          />
        }
      />
    </Card>
  );
}

function SmartSection() {
  const { colors } = useTheme();
  const online = useOnline((s) => s.enabled);
  const enrich = useEnrich();
  const autoLyrics = useAutoLyrics();
  useEffect(() => {
    void refreshEnrich();
    void refreshAutoLyrics();
  }, []);
  const lyricsStatus = !autoLyrics.enabled
    ? undefined
    : autoLyrics.running && autoLyrics.left
      ? `${plural(autoLyrics.left, 'song')} to go`
      : autoLyrics.left
        ? `Paused · ${plural(autoLyrics.left, 'song')} to go`
        : 'Up to date';
  return (
    <Card>
      <Row
        icon="globe"
        color="#3E63DD"
        title="Internet lookups"
        info="Looks up what your songs are missing on free music services: lyrics (LRCLIB), genres, moods and album years (MusicBrainz, ReccoBeats, iTunes) and covers (iTunes, Cover Art Archive). Only song, album and artist names are sent; your music never leaves your phone, and your own tags and edits are never changed."
        right={
          <Switch
            value={online}
            onValueChange={(v) => {
              haptic.tap();
              void setOnline(v).then(() => v && startAutoLyrics());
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
            info="Genres, moods and album years for songs that don't have them, from free music services, so your phone doesn't have to work them out."
            subtitle={
              enrich.enabled && enrich.total
                ? `${enrich.running ? 'Looking up' : 'Looked up'} ${enrich.done} of ${enrich.total} · ${enrich.found} found`
                : undefined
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
                subtitle={`${plural(enrich.done - enrich.found, 'song')} not found yet`}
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
      <Divider inset={56} />
      <Row
        icon="musical-notes"
        color="#D6409F"
        title="Lyrics for every song"
        info={
          online
            ? 'Finds lyrics online for songs without them, synced to the music where possible. With the speech model downloaded, songs not found are transcribed on this phone.'
            : 'Transcribes songs without lyrics on this phone with the speech model. Turn on internet lookups to find most lyrics online in seconds instead.'
        }
        subtitle={lyricsStatus}
        right={
          <Switch
            value={autoLyrics.enabled}
            onValueChange={(v) => {
              haptic.tap();
              if (!v) return void setAutoLyrics(false);
              if (online) return void setAutoLyrics(true);
              withSpeechModel(() => setAutoLyrics(true));
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Lyrics for every song"
          />
        }
      />
    </Card>
  );
}

function DeviceSection() {
  const { colors } = useTheme();
  const online = useOnline((s) => s.enabled);
  const smart = usePlayer((s) => s.smartShuffle);
  const { running, done, failed, total, auto } = useAnalysis();
  const { data: pending } = useQuery((db) => countPendingSuggestions(db));
  const [model, setModel] = useState(installedModel);
  useEffect(() => {
    void refreshAnalysisProgress();
  }, []);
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
        info="musica listens to each song on this phone to find songs that sound alike (for radios and smart shuffle), and the genre and mood of songs the music services don't know."
        value={analysis}
        onPress={() => router.push('/suggestions')}
      />
      <Divider inset={56} />
      <Row
        icon="shuffle"
        color="#6B4EFF"
        title="Smart shuffle"
        info="Shuffle flows between similar-sounding songs and avoids the same artist twice in a row."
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
        icon="mic"
        color="#D6409F"
        title="Speech model"
        info={`Transcribes lyrics on this phone${online ? ' for songs whose lyrics aren’t found online' : ''}. Hindi and Hinglish lyrics are written in Roman script ("Tum hi ho").`}
        value={
          model
            ? `${WHISPER_MODELS[model].label} · ${WHISPER_MODELS[model].mb} MB`
            : 'Not downloaded'
        }
        onPress={() =>
          model
            ? confirm({
                title: 'Delete the speech model?',
                message: online
                  ? 'Frees space. Lyrics are still found online.'
                  : 'Frees space. It downloads again the next time you get lyrics.',
                confirm: 'Delete',
                destructive: true,
                onConfirm: () => {
                  if (!online) void setAutoLyrics(false);
                  deleteModels();
                  setModel(null);
                },
              })
            : withSpeechModel(() => {
                setModel(installedModel());
                toast('Speech model ready', 'checkmark-circle');
                startAutoLyrics();
              })
        }
      />
    </Card>
  );
}

function VoiceSection() {
  const { colors } = useTheme();
  const spoken = useVoicePrefs((s) => s.spoken);
  const [voiceModel, setVoiceModel] = useState(voiceModelInstalled);
  const [learned, setLearned] = useState(0);
  useEffect(() => {
    void loadVoicePrefs();
    void aliasCount().then(setLearned);
  }, []);
  const onPhone = offlineRecognizer();
  const speechValue = onPhone
    ? 'On this phone'
    : voiceModel
      ? `Whisper · ${VOICE_MODEL.mb} MB`
      : installedModel()
        ? 'Whisper (lyrics model)'
        : 'Not set up';
  const download = async () => {
    const id = useToast.getState().show({
      message: `Downloading the speech model (${VOICE_MODEL.mb} MB)…`,
      icon: 'cloud-download',
      progress: 0,
      sticky: true,
    });
    try {
      await downloadVoiceModel((f) => useToast.getState().update(id, { progress: f }));
      useToast.getState().hide(id);
      setVoiceModel(true);
      toast('Voice commands are ready', 'mic');
    } catch {
      useToast.getState().hide(id);
      toast('Download failed · check your connection', 'cloud-offline');
    }
  };
  return (
    <Card>
      <Row
        icon="chatbubble-ellipses"
        color="#0090FF"
        title="Spoken replies"
        info="musica says what it did (“Playing Kesariya”) with the phone’s own voice, and lowers the music meanwhile. Off: the card and a tap only."
        right={
          <Switch
            value={spoken}
            disabled={!canSpeak()}
            onValueChange={(v) => {
              haptic.tap();
              void setSpoken(v);
            }}
            trackColor={{ true: colors.accent }}
            thumbColor="#FFFFFF"
            accessibilityLabel="Spoken replies"
          />
        }
      />
      <Divider inset={56} />
      <Row
        icon="mic-circle"
        color="#30A46C"
        title="Speech recognition"
        info="What you say is turned into text on this phone, never sent anywhere. Phones without offline speech recognition use a Whisper model (a one-time download, only when you agree)."
        value={speechValue}
        onPress={
          voiceModel
            ? () =>
                confirm({
                  title: 'Delete the voice model?',
                  message: onPhone
                    ? 'This phone recognizes speech by itself, so the voice model isn’t needed.'
                    : 'Frees space. Voice commands offer to download it again.',
                  confirm: 'Delete',
                  destructive: true,
                  onConfirm: () => {
                    deleteVoiceModel();
                    setVoiceModel(false);
                  },
                })
            : onPhone || installedModel()
              ? undefined
              : () =>
                  confirm({
                    title: `Download the voice model (${VOICE_MODEL.mb} MB)?`,
                    message:
                      'This phone can’t recognize speech offline. After this one-time download, everything you say stays on this phone.',
                    confirm: `Download · ${VOICE_MODEL.mb} MB`,
                    onConfirm: () => void download(),
                  })
        }
      />
      <Divider inset={56} />
      <Row
        icon="school"
        color="#8E4EC6"
        title="Learned names"
        info="When you pick from “Which one?”, musica remembers what it heard for that choice, so saying it again plays it straight away. Stored on this phone only."
        value={learned ? plural(learned, 'name') : 'None yet'}
        onPress={
          learned
            ? () =>
                confirm({
                  title: 'Forget learned names?',
                  message: 'The voice assistant asks “Which one?” again for those names.',
                  confirm: 'Forget',
                  destructive: true,
                  onConfirm: () => void forgetAliases().then(() => setLearned(0)),
                })
            : undefined
        }
      />
    </Card>
  );
}

function RemixSection() {
  const lengths = useRemixLengths();
  useEffect(() => {
    void loadRemixLengths();
  }, []);
  const pick = (kind: 'album' | 'evolution', title: string) =>
    showActions({
      title,
      subtitle: 'How much of each song plays',
      actions: (Object.keys(REMIX_LENGTHS) as RemixLength[]).map((l) => ({
        label: REMIX_LENGTHS[l].label,
        icon: 'time-outline' as const,
        selected: lengths[kind] === l,
        onPress: () => void setRemixLength(kind, l),
      })),
    });
  return (
    <Card>
      <Row
        icon="disc"
        color="#8E4EC6"
        title="Album remixes"
        value={REMIX_LENGTHS[lengths.album].label}
        onPress={() => pick('album', 'Album remix length')}
      />
      <Divider inset={56} />
      <Row
        icon="time"
        color="#E5484D"
        title="Evolution remixes"
        value={REMIX_LENGTHS[lengths.evolution].label}
        onPress={() => pick('evolution', 'Evolution remix length')}
      />
      <Divider inset={56} />
      <Row
        icon="calendar"
        color="#2CB67D"
        title="Your week in a mix, every week"
        subtitle="Made while musica is open, from what you played most"
        right={
          <Switch
            value={lengths.weeklyAuto}
            onValueChange={(v) => {
              haptic.tap();
              void setWeeklyAuto(v);
            }}
            accessibilityLabel="Make your week in a mix every week"
          />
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
          <Row
            icon="albums"
            color="#D6409F"
            title="Studio"
            onPress={() => router.push('/studio')}
          />
        </>
      )}
    </Card>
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
  const hideMic = useHideMicOnScroll();
  const { data: stats } = useQuery((db) =>
    db.get<{ n: number; size: number; dur: number }>(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size, COALESCE(SUM(duration), 0) AS dur FROM tracks',
    ),
  );
  const total = stats?.dur ?? 0;
  const length = total >= 3600 ? `${Math.round(total / 3600)} hr` : `${Math.round(total / 60)} min`;

  return (
    <ScrollView
      onScroll={hideMic}
      scrollEventThrottle={32}
      contentContainerStyle={{ paddingBottom: pad }}
    >
      <ScreenHeader title="Settings" />
      <View style={styles.body}>
        <Txt variant="caption" tone="secondary" style={styles.label}>
          PLAYBACK
        </Txt>
        <PlaybackSection />

        <Txt variant="caption" tone="secondary" style={styles.label}>
          VOICE ASSISTANT
        </Txt>
        <VoiceSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          Tap the mic above the tabs and say what to play, in English or Hinglish (“Arijit ke gaane
          chalao”). Long-press it to type instead.
        </Txt>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          STUDIO
        </Txt>
        <StudioSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          Sing along to your songs: karaoke with the singer removed, pitch scoring and recording.
        </Txt>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          REMIXES
        </Txt>
        <RemixSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          How long album and artist evolution remixes are. For remixes of songs you pick, you choose
          the length as you make it.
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
          <Divider inset={56} />
          <Row
            icon="bulb"
            color="#F5B000"
            title="Tips & gestures"
            onPress={() => router.push('/tips')}
          />
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          SMART FEATURES
        </Txt>
        <SmartSection />
        <Txt variant="subhead" tone="tertiary" style={styles.note}>
          With internet lookups on, lyrics, genres, moods, album years and covers come from free
          music services, so your phone does less work.
        </Txt>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          ON THIS PHONE
        </Txt>
        <DeviceSection />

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
    paddingVertical: space.sm,
    minHeight: 52,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  icon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  footer: { textAlign: 'center', marginTop: space.xxxl, letterSpacing: 0 },
  note: { marginTop: space.sm, marginHorizontal: space.xs, lineHeight: 18 },
});
