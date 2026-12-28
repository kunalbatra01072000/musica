import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import type { GuitarChart } from '@/db/repos/guitar';
import { deleteGuitarChart } from '@/db/repos/guitar';
import { getTrack, type TrackRow } from '@/db/repos/library';
import { getSetting, setSetting } from '@/db/repos/settings';
import type { StudioAsset } from '@/db/repos/studio';
import { makeChart, savedChart } from '@/guitar/analyze';
import { type Backing, BACKINGS, chartPattern, isStrum, strumBacking } from '@/guitar/backing';
import {
  type ChordId,
  chordName,
  chordUsage,
  flatKey,
  shapeName,
  NO_CHORD,
  spanAt,
  transpose,
} from '@/guitar/chords';
import {
  CHORD_MODEL,
  chordModelInstalled,
  downloadChordModel,
  guitarAvailable,
  tunerAvailable,
} from '@/guitar/model';
import {
  barText,
  clampPitch,
  countInBeatMs,
  liveMix,
  PITCH_WARN,
  type Simplify,
  SIMPLIFY_LABEL,
  simplifyChords,
  SPEED_MIN,
  SPEED_STEP,
  strumBars,
} from '@/guitar/practice';
import { barGrid, chordPro, chordsOverLine } from '@/guitar/sheet';
import { type CapoChoice, capoChoices, shapeWithCapo } from '@/guitar/shapes';
import { PATTERNS, patternText } from '@/guitar/strum';
import { ChordDiagram } from '@/guitar/ui/ChordDiagram';
import { backdrop, type Palette } from '@/lib/color';
import { userMessage } from '@/lib/errors';
import { absUri } from '@/lib/paths';
import { MusicaStudio } from '@/native/studio';
import { pause as pausePlayer, restoreAudioMode } from '@/player/engine';
import { toast } from '@/store/toast';
import { linesFor } from '@/studio/lines';
import { useLive } from '@/studio/live';
import type { KaraokeLine } from '@/studio/melody';
import { preparedAsset, setSinging } from '@/studio/prepare';
import { radius, space } from '@/theme/tokens';
import { Button, fmtTime, haptic, IconButton, PressableScale, Txt } from '@/ui/primitives';
import { SheetHost, showActions } from '@/ui/sheets';
import { Slider } from '@/ui/Slider';
import { ToastHost } from '@/ui/ToastHost';

type Phase = 'loading' | 'consent' | 'analyzing' | 'ready' | 'error';
const ACCENT = '#FFD54A';
/** Guide vocal level to start with: the singer softly, to keep you on track. */
const GUIDE = 0.2;
const guideFor = (b: Backing) => (b === 'strum' ? 0 : b === 'original' ? 1 : GUIDE);
const LEVELS: Simplify[] = ['beginner', 'normal', 'full'];

interface Loop {
  start: number;
  end: number;
  label: string;
}

export default function GuitarMode() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const trackId = Number(id);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [track, setTrack] = useState<TrackRow | null>(null);
  const [asset, setAsset] = useState<StudioAsset | null>(null);
  const [chart, setChart] = useState<GuitarChart | null>(null);
  const [lines, setLines] = useState<KaraokeLine[]>([]);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [downloading, setDownloading] = useState<number | null>(null);
  const [duration, setDuration] = useState(0);
  // Song pitch (semitones, moves the backing too) and the capo you put on.
  const [pitch, setPitch] = useState(0);
  const [capo, setCapo] = useState<number | null>(null);
  const [guide, setGuide] = useState(GUIDE);
  const [music, setMusic] = useState(1);
  const [mixOpen, setMixOpen] = useState(false);
  // Practice: simpler chords, what you play along with, and slowing down (pitch unchanged).
  const [level, setLevel] = useState<Simplify>('beginner');
  const [backing, setBacking] = useState<Backing>('strum-guide');
  const [speed, setSpeed] = useState(1);
  const [busy, setBusy] = useState<{ label: string; progress: number | null } | null>(null);
  const busyRef = useRef(false);
  const speedRef = useRef(1);
  const mixRef = useRef({ pitch: 0, guide: GUIDE, music: 1 });
  /** What the engine has loaded: 'instrumental' or 'strum-<level>'. */
  const loadedKind = useRef('');
  const backingRun = useRef(0);
  const [countInOn, setCountInOn] = useState(true);
  const [countIn, setCountIn] = useState(0);
  const [loop, setLoopState] = useState<Loop | null>(null);
  const loopRef = useRef<Loop | null>(null);
  const countRun = useRef(0);
  const lastPos = useRef(0);
  const loaded = useRef(false);
  const mounted = useRef(true);
  const sheetRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rowY = useRef<number[]>([]);
  const playing = useLive((s) => s.playing);
  const position = useLive((s) => s.position);

  // ---------- Load ----------

  const loadEngine = useCallback(async (a: StudioAsset) => {
    const studio = MusicaStudio!;
    await pausePlayer();
    const r = await studio.load(absUri(a.instrumentalPath)!, absUri(a.vocalsPath)!);
    if (!mounted.current) {
      studio.unload();
      return;
    }
    loaded.current = true;
    loadedKind.current = 'instrumental';
    studio.setMix(liveMix({ music: 1, guide: mixRef.current.guide, key: 0, speed: 1 }));
    studio.setMonitor(false);
    setDuration(r.duration);
    useLive.setState({ position: 0, playing: false, pitch: 0, level: 0, onPitch: null, score: null });
  }, []);

  const analyze = useCallback(
    async (t: TrackRow, a: StudioAsset) => {
      setPhase('analyzing');
      setProgress(0);
      const c = await makeChart(t, absUri(a.instrumentalPath)!, (p) => mounted.current && setProgress(p));
      if (!mounted.current) return;
      setChart(c);
      setPhase('ready');
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        if (!guitarAvailable() || !MusicaStudio) throw new Error('Install the latest musica build to use Guitar mode');
        const t = await getTrack(await openDb(), trackId);
        if (!t) throw new Error('Song not found');
        const a = await preparedAsset(t.id);
        if (!a) throw new Error('Prepare this song for karaoke first (Sing on the song)');
        const db = await openDb();
        const lv = await getSetting<Simplify>(db, 'guitar.simplify', 'beginner');
        const bk = await getSetting<Backing>(db, 'guitar.backing', 'strum-guide');
        if (!alive) return;
        const b = BACKINGS.some((x) => x.id === bk) ? bk : 'strum-guide';
        setLevel(LEVELS.includes(lv) ? lv : 'beginner');
        setBacking(b);
        setGuide(guideFor(b));
        mixRef.current.guide = guideFor(b);
        setTrack(t);
        setAsset(a);
        await loadEngine(a);
        const saved = await savedChart(t.id);
        if (!alive) return;
        if (saved) {
          setChart(saved);
          setPhase('ready');
        } else if (chordModelInstalled()) await analyze(t, a);
        else setPhase('consent');
      } catch (e) {
        if (!alive) return;
        setError(userMessage(e, 'Something went wrong getting the chords'));
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [trackId, loadEngine, analyze]);

  // Lyrics need the song's length to time plain (unsynced) lines; load them again once known.
  useEffect(() => {
    if (!track || !asset || !duration) return;
    let alive = true;
    void linesFor(track.id, asset, duration).then((kl) => alive && setLines(kl));
    return () => {
      alive = false;
    };
  }, [track, asset, duration]);

  // Leaving: stop and hand the audio back to the player (AirPlay keeps working).
  useEffect(() => {
    mounted.current = true;
    setSinging(true);
    return () => {
      mounted.current = false;
      setSinging(false);
      MusicaStudio?.cancelChords?.();
      if (loaded.current) MusicaStudio?.unload();
      void restoreAudioMode();
    };
  }, []);

  // ---------- Chords as you play them ----------

  // Beginner (default): a chord per bar, so changes land where a strumming pattern starts.
  const simple = useMemo(
    () => (chart ? simplifyChords(chart.chords, chart.bars, chart.beats, level) : []),
    [chart, level],
  );
  const sounding = useMemo(
    () => simple.map((s) => ({ ...s, chord: transpose(s.chord, pitch) })),
    [simple, pitch],
  );
  const choices: CapoChoice[] = useMemo(() => capoChoices(chordUsage(sounding)), [sounding]);
  const capoNow = capo ?? choices[0]?.capo ?? 0;
  const flats = chart ? flatKey((chart.key + pitch + 12) % 12, chart.minor) : false;
  const shapeOf = (c: ChordId) => shapeWithCapo(c, capoNow);
  const soundName = (c: ChordId) => chordName(c, flats);

  const nowIdx = spanAt(sounding, position + 0.05);
  const now = nowIdx >= 0 ? sounding[nowIdx]! : null;
  let nextIdx = nowIdx + 1;
  while (nextIdx < sounding.length && sounding[nextIdx]!.chord === NO_CHORD) nextIdx++;
  const next = sounding[nextIdx] ?? null;
  const beatLen = chart ? 60 / chart.bpm : 0.5;
  const beatsToNext = next ? Math.max(0, Math.ceil((next.start - position) / beatLen - 0.05)) : 0;

  // ---------- Transport ----------

  const engineMix = useCallback(
    (p: number, g: number, m: number) => {
      mixRef.current = { pitch: p, guide: g, music: m };
      MusicaStudio?.setMix(liveMix({ music: m, guide: g, key: p, speed: speedRef.current }));
    },
    [],
  );

  const speedOK = !!MusicaStudio?.liveFeatures?.includes('speed');
  const changeSpeed = (d: number) => {
    const s = Math.round(Math.max(SPEED_MIN, Math.min(1, speed + d * SPEED_STEP)) * 100) / 100;
    if (s === speed) return;
    haptic.tap();
    speedRef.current = s;
    setSpeed(s);
    engineMix(pitch, guide, music);
  };

  const pickBacking = (b: Backing) => {
    haptic.tap();
    setBacking(b);
    const g = guideFor(b);
    setGuide(g);
    engineMix(pitch, g, music);
    void openDb().then((db) => setSetting(db, 'guitar.backing', b));
  };

  const pickLevel = (l: Simplify) => {
    haptic.tap();
    setLevel(l);
    void openDb().then((db) => setSetting(db, 'guitar.simplify', l));
  };

  const changePitch = (delta: number) => {
    const p = clampPitch(pitch + delta);
    if (p === pitch) return;
    haptic.tap();
    setPitch(p);
    // A new pitch gets the capo that suits it best again.
    setCapo(null);
    engineMix(p, guide, music);
  };

  /** 4 beats at the song's tempo (with a tap you can feel); false if stopped meanwhile. */
  const countDown = async (): Promise<boolean> => {
    const run = ++countRun.current;
    for (const n of [1, 2, 3, 4]) {
      if (run !== countRun.current || !mounted.current) return false;
      setCountIn(n);
      haptic.tap();
      await new Promise((r) => setTimeout(r, countInBeatMs(chart?.bpm ?? 120, speedRef.current)));
    }
    setCountIn(0);
    return run === countRun.current && mounted.current;
  };

  const startFrom = async (t: number, withCount: boolean) => {
    const studio = MusicaStudio;
    if (!studio || busyRef.current) return;
    studio.pause();
    studio.seek(t);
    lastPos.current = t;
    useLive.setState({ position: t });
    if (withCount && !(await countDown())) return;
    studio.play();
  };

  const togglePlay = () => {
    const studio = MusicaStudio;
    if (!studio || busyRef.current) return;
    if (countIn) {
      countRun.current++;
      setCountIn(0);
      return;
    }
    if (playing) {
      studio.pause();
      return;
    }
    const l = loopRef.current;
    const pos = useLive.getState().position;
    const from = l && (pos < l.start || pos >= l.end - 0.2) ? l.start : pos >= duration - 0.5 ? 0 : pos;
    void startFrom(from, countInOn);
  };

  const setLoop = (l: Loop | null) => {
    loopRef.current = l;
    setLoopState(l);
    if (l) void startFrom(l.start, countInOn);
  };

  // Engine ticks: position, and the loop going round.
  useEffect(() => {
    const studio = MusicaStudio;
    if (!studio || phase !== 'ready') return;
    const tick = studio.addListener('onTick', (e) => {
      useLive.setState({ position: e.position, playing: e.playing });
      const before = lastPos.current;
      lastPos.current = e.position;
      const l = loopRef.current;
      if (l && e.playing && before < l.end && e.position >= l.end && e.position - before < 1.5)
        void startFrom(l.start, countInOn);
    });
    const ended = studio.addListener('onEnded', () => useLive.setState({ playing: false }));
    const interrupted = studio.addListener('onInterrupted', () =>
      toast('Paused: another app took the audio', 'pause'),
    );
    return () => {
      tick.remove();
      ended.remove();
      interrupted.remove();
    };
    // startFrom reads refs and the latest count-in choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, countInOn]);

  // The engine plays the chosen backing: the strum (made for the chord level) or the instrumental.
  useEffect(() => {
    const studio = MusicaStudio;
    if (phase !== 'ready' || !chart || !track || !asset || !studio) return;
    const strum = isStrum(backing);
    const kind = strum ? `strum-${level}` : 'instrumental';
    if (kind === loadedKind.current) return;
    const run = ++backingRun.current;
    const current = () => mounted.current && run === backingRun.current;
    void (async () => {
      const pos = useLive.getState().position;
      studio.pause();
      countRun.current++;
      setCountIn(0);
      busyRef.current = true;
      try {
        let uri = absUri(asset.instrumentalPath)!;
        if (strum) {
          setBusy({ label: 'Making the guitar strum…', progress: 0 });
          uri = await strumBacking(track.id, chart, level, (p) => {
            if (current()) setBusy({ label: 'Making the guitar strum…', progress: p });
          });
        }
        if (!current()) return;
        setBusy({ label: 'Loading the backing…', progress: null });
        await studio.load(uri, absUri(asset.vocalsPath)!);
        if (!current()) return;
        loadedKind.current = kind;
        studio.setMonitor(false);
        const m = mixRef.current;
        engineMix(m.pitch, m.guide, m.music);
        studio.seek(pos);
        useLive.setState({ position: pos, playing: false });
      } catch (e) {
        if (current()) toast(userMessage(e, 'Couldn’t switch what you play along with'), 'alert-circle');
      } finally {
        if (run === backingRun.current) {
          busyRef.current = false;
          if (mounted.current) setBusy(null);
        }
      }
    })();
  }, [phase, chart, track, asset, backing, level, engineMix]);

  // ---------- Actions ----------

  const consent = async (download: boolean) => {
    if (!track || !asset) return;
    try {
      if (download) {
        setDownloading(0);
        await downloadChordModel((f) => mounted.current && setDownloading(f));
        setDownloading(null);
      }
      await analyze(track, asset);
    } catch (e) {
      setDownloading(null);
      setError(userMessage(e, 'Couldn’t get the chords'));
      setPhase('error');
    }
  };

  const improve = () =>
    showActions({
      title: 'Better chords',
      subtitle: `These are basic chords. The chord model (${CHORD_MODEL.mb} MB, once) gets them right far more often.`,
      actions: [
        {
          label: `Download · ${CHORD_MODEL.mb} MB`,
          icon: 'cloud-download-outline',
          onPress: async () => {
            if (!track || !asset) return;
            await deleteGuitarChart(await openDb(), track.id);
            void consent(true);
          },
        },
      ],
    });

  const pickCapo = () =>
    showActions({
      title: 'Capo',
      subtitle: 'Put the capo on this fret and play these shapes. Easiest first.',
      actions: choices.slice(0, 6).map((c) => ({
        label: `${c.capo ? `Capo ${c.capo}` : 'No capo'}: ${c.shapes
          .slice(0, 5)
          .map((s) => shapeName(s.chord))
          .join(' ')}${c.barreShare > 0 ? ' · some barre' : ''}`,
        icon: 'git-commit-outline' as const,
        selected: c.capo === capoNow,
        onPress: () => setCapo(c.capo),
      })),
    });

  const share = async () => {
    if (!chart || !track) return;
    const pattern = PATTERNS.find((p) => p.id === chart.strum.pattern);
    const text = chordPro(simple, lines, chart.bars, chart.beats, {
      title: track.title,
      artist: track.artist,
      semitones: pitch,
      capo: capoNow,
      flats,
      strum: pattern ? patternText(pattern) : null,
    });
    try {
      await Share.share({ message: text, title: `${track.title} (chords)` });
    } catch (e) {
      toast(userMessage(e, 'Couldn’t open sharing'), 'alert-circle');
    }
  };

  /** Loop the bars a lyric line (or a bar) covers. */
  const loopBars = (from: number, to: number) => {
    if (!chart) return;
    const bars = chart.bars;
    let a = 0;
    for (let i = 0; i < bars.length; i++) if (bars[i]! <= from + 0.1) a = i;
    let b = a + 1;
    while (b < bars.length && bars[b]! < to - 0.1) b++;
    const start = bars[a] ?? from;
    const end = bars[b] ?? Math.min(duration, to + 2);
    setLoop({ start, end, label: b - a === 1 ? `bar ${a + 1}` : `bars ${a + 1}–${b}` });
  };

  // ---------- UI ----------

  let palette: Palette | null = null;
  try {
    palette = track?.palette ? (JSON.parse(track.palette) as Palette) : null;
  } catch {
    palette = null;
  }
  const tint = backdrop(palette?.base ?? '#1F3A2E', true);
  const suggested = chart ? PATTERNS.find((p) => p.id === chart.strum.pattern) : undefined;
  const showPattern = !!chart && chart.strum.confidence !== 'low' && !!suggested;
  const pattern = chart ? chartPattern(chart) : PATTERNS[0]!;
  // The pattern bar by bar, restarting on each chord change, with the chord on its strokes.
  const sBars = useMemo(
    () => (chart ? strumBars(sounding, chart.bars, chart.beats, pattern) : []),
    [chart, sounding, pattern],
  );
  const curBar = sBars.find((b) => position >= b.start - 0.02 && position < b.end) ?? sBars[0];
  // Where you are in the bar: beat (0..3) and eighth (0..7).
  const barIdx = chart ? Math.max(0, chart.bars.findLastIndex((b) => b <= position + 0.02)) : 0;
  const barStart = chart?.bars[barIdx] ?? 0;
  const barLen = chart ? (chart.bars[barIdx + 1] ?? barStart + 4 * beatLen) - barStart : 4 * beatLen;
  const eighth = curBar ? Math.max(0, curBar.slots.findLastIndex((s) => s.t <= position + 0.02)) : 0;
  const curLine = lines.findIndex((l) => position >= l.start - 0.3 && position < l.end + 0.3);
  const follow = lines.length > 0 ? curLine : barIdx;
  // The sheet re-renders only when the line or bar changes, not on every 30 Hz tick.
  const sheetName = useCallback(
    (c: ChordId) => shapeName(c < 0 ? c : shapeWithCapo(c, capoNow).chord),
    [capoNow],
  );
  const rowActs = useRef({ tap: (_i: number) => {}, hold: (_i: number) => {} });
  useEffect(() => {
    rowActs.current = {
      tap: (i) => {
        if (!chart) return;
        const t = lines.length > 0 ? Math.max(0, lines[i]!.start - 2 * beatLen) : chart.bars[i]!;
        void startFrom(t, countInOn);
      },
      hold: (i) => {
        if (!chart) return;
        if (lines.length > 0) loopBars(lines[i]!.start, lines[i]!.end);
        else loopBars(chart.bars[i]!, chart.bars[i + 1] ?? chart.bars[i]! + barLen);
      },
    };
  });
  const onRow = useCallback((i: number) => rowActs.current.tap(i), []);
  const onRowLong = useCallback((i: number) => rowActs.current.hold(i), []);
  const onRowLayout = useCallback((i: number, y: number) => {
    rowY.current[i] = y;
  }, []);

  // Keep the line (or bar) you're on in view, a little below the top.
  useEffect(() => {
    if (!playing || follow < 0) return;
    const y = rowY.current[follow];
    if (y !== undefined) sheetRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });
  }, [follow, playing]);

  return (
    <View style={styles.root}>
      <LinearGradient colors={[tint, '#0B0B0F']} style={StyleSheet.absoluteFill} />
      {track?.artwork && (
        <Image
          source={{ uri: absUri(track.artwork) }}
          style={[StyleSheet.absoluteFill, { opacity: 0.12 }]}
          blurRadius={60}
        />
      )}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton name="chevron-down" label="Close" color="#fff" onPress={() => router.back()} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Txt variant="headline" tone="white" numberOfLines={1}>
            {track?.title ?? ''}
          </Txt>
          <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.7 }}>
            {chart
              ? `Guitar · ${Math.round(chart.bpm)} BPM${chart.source === 'template' ? ' · basic chords' : ''}`
              : (track?.artist ?? '')}
          </Txt>
        </View>
        {tunerAvailable() && phase === 'ready' ? (
          <IconButton
            name="speedometer-outline"
            label="Tune your guitar"
            color="#fff"
            onPress={() => {
              MusicaStudio?.pause();
              countRun.current++;
              setCountIn(0);
              router.push({ pathname: '/tuner', params: { from: 'guitar' } });
            }}
          />
        ) : null}
        {chart ? (
          <IconButton
            name="share-outline"
            label="Share the chord sheet"
            color="#fff"
            onPress={() => void share()}
          />
        ) : (
          <View style={{ width: 52 }} />
        )}
      </View>

      {(phase === 'loading' || phase === 'analyzing') && (
        <View style={styles.center} accessibilityLiveRegion="polite">
          <MaterialCommunityIcons name="guitar-acoustic" size={48} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            {phase === 'loading' ? 'Loading the backing track…' : 'Working out the chords…'}
          </Txt>
          {phase === 'analyzing' && (
            <>
              <Txt variant="subhead" tone="white" style={styles.note}>
                musica listens to the music on this phone: the chords, the beat and how it&apos;s
                strummed. It takes a few seconds, once per song.
              </Txt>
              <View style={styles.bar}>
                <View style={[styles.barFill, { width: `${Math.max(3, progress * 100)}%` }]} />
              </View>
            </>
          )}
          {phase === 'loading' && <ActivityIndicator color="#fff" />}
        </View>
      )}

      {phase === 'consent' && (
        <View style={styles.center}>
          <MaterialCommunityIcons name="guitar-acoustic" size={48} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            Get the chords
          </Txt>
          <Txt variant="subhead" tone="white" style={styles.note}>
            Guitar mode works out the chords on this phone with a chord model, a one-time download
            of {CHORD_MODEL.mb} MB. Nothing is uploaded.
          </Txt>
          {downloading !== null ? (
            <>
              <View style={styles.bar}>
                <View style={[styles.barFill, { width: `${Math.max(3, downloading * 100)}%` }]} />
              </View>
              <Txt variant="caption" tone="white" style={{ opacity: 0.8 }}>
                {Math.round(downloading * CHORD_MODEL.mb)} MB of {CHORD_MODEL.mb} MB
              </Txt>
            </>
          ) : (
            <>
              <Button
                title={`Download · ${CHORD_MODEL.mb} MB`}
                icon="cloud-download-outline"
                onPress={() => void consent(true)}
                style={{ alignSelf: 'stretch' }}
              />
              <Button
                title="Use basic chords"
                kind="secondary"
                onDark
                onPress={() => void consent(false)}
                style={{ alignSelf: 'stretch' }}
              />
            </>
          )}
        </View>
      )}

      {phase === 'error' && (
        <View style={styles.center}>
          <Ionicons name="alert-circle" size={44} color="#fff" />
          <Txt variant="headline" tone="white" style={{ textAlign: 'center' }}>
            {error}
          </Txt>
          <Button title="Close" kind="secondary" onDark onPress={() => router.back()} />
        </View>
      )}

      {phase === 'ready' && chart && (
        <>
          <View style={styles.nowRow}>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <Txt variant="caption" tone="white" style={styles.label}>
                PLAY
              </Txt>
              {now && now.chord !== NO_CHORD ? (
                <>
                  <ChordDiagram shape={shapeOf(now.chord)} width={Math.min(150, width * 0.36)} />
                  {capoNow > 0 && (
                    <Txt variant="caption" tone="white" style={styles.sounds}>
                      sounds {soundName(now.chord)}
                    </Txt>
                  )}
                </>
              ) : (
                // Holds the diagram's place so the row doesn't jump.
                <View style={{ alignItems: 'center', justifyContent: 'center' }}>
                  <View style={{ opacity: 0 }} importantForAccessibility="no-hide-descendants">
                    <ChordDiagram shape={shapeOf(0)} width={Math.min(150, width * 0.36)} />
                  </View>
                  <Txt variant="display" tone="white" style={{ opacity: 0.6, position: 'absolute' }}>
                    –
                  </Txt>
                </View>
              )}
            </View>
            <View style={{ width: width * 0.3, alignItems: 'center', opacity: 0.75 }}>
              <Txt variant="caption" tone="white" style={styles.label}>
                {next ? (beatsToNext <= 4 && playing ? `NEXT · IN ${beatsToNext}` : 'NEXT') : ''}
              </Txt>
              {next && <ChordDiagram shape={shapeOf(next.chord)} width={Math.min(84, width * 0.2)} />}
            </View>
          </View>

          <View style={styles.strum} accessible accessibilityLabel={curBar ? `Strum: ${barText(curBar, sheetName)}` : 'Strum'}>
            {(curBar?.slots ?? []).map((s, k) => (
              <View key={k} style={{ alignItems: 'center', gap: 2 }}>
                <Txt variant="caption" style={[styles.slotChord, { opacity: s.label && s.chord !== NO_CHORD ? 1 : 0 }]}>
                  {s.label && s.chord !== NO_CHORD ? sheetName(s.chord) : '·'}
                </Txt>
                <View style={[styles.slot, playing && k === eighth && styles.slotOn]}>
                  <Txt variant="callout" tone="white" style={{ fontWeight: '800', opacity: s.stroke === '-' ? 0.35 : 1 }}>
                    {s.stroke === 'D' ? '↓' : s.stroke === 'U' ? '↑' : '·'}
                  </Txt>
                </View>
              </View>
            ))}
          </View>
          <Txt variant="caption" tone="white" style={styles.strumNote}>
            {showPattern
              ? `Suggested strum · ${chart.strum.confidence === 'high' ? 'fits the song well' : 'a good fit'}`
              : `Down on each beat · try ${patternText(suggested ?? PATTERNS[1]!)} once it's easy`}
            {level !== 'full' ? ` · ${SIMPLIFY_LABEL[level].toLowerCase()} chords` : ''}
          </Txt>

          <Sheet
            scrollRef={sheetRef}
            chart={chart}
            lines={lines}
            spans={sounding}
            name={sheetName}
            current={follow}
            onRow={onRow}
            onRowLong={onRowLong}
            onRowLayout={onRowLayout}
          />

          <View style={[styles.controls, { paddingBottom: insets.bottom + space.md }]}>
            {busy && (
              <View style={styles.loopBar} accessibilityLiveRegion="polite">
                <ActivityIndicator color={ACCENT} size="small" />
                <Txt variant="caption" tone="white" style={{ flex: 1, letterSpacing: 0 }}>
                  {busy.label}
                  {busy.progress !== null ? ` ${Math.round(busy.progress * 100)}%` : ''}
                </Txt>
              </View>
            )}
            {loop && (
              <View style={styles.loopBar}>
                <Ionicons name="repeat" size={16} color={ACCENT} />
                <Txt variant="caption" tone="white" style={{ flex: 1, letterSpacing: 0 }}>
                  Looping {loop.label}
                </Txt>
                <IconButton name="close" label="Stop looping" color="#fff" onPress={() => setLoop(null)} />
              </View>
            )}
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${duration ? (position / duration) * 100 : 0}%` }]} />
            </View>
            <View style={styles.times}>
              <Txt variant="caption" tone="white" style={styles.time}>
                {fmtTime(position)}
              </Txt>
              <Txt variant="caption" tone="white" style={styles.time}>
                -{fmtTime(Math.max(0, duration - position))}
              </Txt>
            </View>
            <View style={styles.transport}>
              <Chip
                icon="timer-outline"
                label="Count-in"
                on={countInOn}
                onPress={() => setCountInOn((v) => !v)}
              />
              <PressableScale
                style={styles.play}
                onPress={togglePlay}
                accessibilityLabel={playing || countIn ? 'Pause' : 'Play'}
              >
                <Ionicons
                  name={playing || countIn ? 'pause' : 'play'}
                  size={32}
                  color="#000"
                  style={!(playing || countIn) ? { marginLeft: 4 } : null}
                />
              </PressableScale>
              <Chip
                icon="refresh"
                label="Start over"
                onPress={() => void startFrom(loop?.start ?? 0, countInOn)}
              />
            </View>
            <View style={styles.tools}>
              <View style={styles.pitchBox}>
                <IconButton name="remove" label="Lower the song" color="#fff" onPress={() => changePitch(-1)} />
                <Txt variant="callout" tone="white" style={{ minWidth: 64, textAlign: 'center' }}>
                  {pitch ? `Pitch ${pitch > 0 ? '+' : ''}${pitch}` : 'Pitch'}
                </Txt>
                <IconButton name="add" label="Raise the song" color="#fff" onPress={() => changePitch(1)} />
              </View>
              <Chip icon="git-commit-outline" label={capoNow ? `Capo ${capoNow}` : 'No capo'} onPress={pickCapo} />
              {speedOK && (
                <View style={styles.pitchBox}>
                  <IconButton name="remove" label="Slower" color="#fff" onPress={() => changeSpeed(-1)} />
                  <Txt
                    variant="callout"
                    tone="white"
                    style={{ minWidth: 64, textAlign: 'center' }}
                    accessibilityLabel={`Speed ${Math.round(speed * 100)} percent`}
                  >
                    {speed < 1 ? `${Math.round(speed * 100)}%` : 'Speed'}
                  </Txt>
                  <IconButton name="add" label="Faster" color="#fff" onPress={() => changeSpeed(1)} />
                </View>
              )}
              <Chip icon="options" label="Options" on={mixOpen} onPress={() => setMixOpen((v) => !v)} />
            </View>
            {pitch !== 0 && (
              <Txt variant="caption" tone="white" style={styles.pitchNote}>
                The song plays {Math.abs(pitch)} semitone{Math.abs(pitch) > 1 ? 's' : ''}{' '}
                {pitch > 0 ? 'higher' : 'lower'}; the chords and capo follow.
                {Math.abs(pitch) > PITCH_WARN ? ' This far, the music can sound a little processed.' : ''}
              </Txt>
            )}
            {mixOpen && (
              // Scrolls within a third of the screen so the song and its lyrics stay in view.
              <ScrollView style={{ maxHeight: height * 0.3 }} contentContainerStyle={styles.mix}>
                <Txt variant="caption" tone="white" style={styles.optLabel}>
                  PLAY ALONG WITH
                </Txt>
                <View style={styles.opts}>
                  {BACKINGS.map((b) => (
                    <Chip key={b.id} label={b.label} on={backing === b.id} onPress={() => pickBacking(b.id)} />
                  ))}
                </View>
                <Txt variant="caption" tone="white" style={styles.optLabel}>
                  CHORDS
                </Txt>
                <View style={styles.opts}>
                  {LEVELS.map((l) => (
                    <Chip key={l} label={SIMPLIFY_LABEL[l]} on={level === l} onPress={() => pickLevel(l)} />
                  ))}
                  <Chip
                    icon="document-text-outline"
                    label="Practice sheet"
                    onPress={() => {
                      MusicaStudio?.pause();
                      countRun.current++;
                      setCountIn(0);
                      router.push(`/guitar/sheet/${trackId}`);
                    }}
                  />
                </View>
                <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                  Music {Math.round(music * 100)}%
                </Txt>
                <Slider
                  value={music}
                  onChange={(v) => {
                    setMusic(v);
                    engineMix(pitch, guide, v);
                  }}
                  accessibilityLabel="Music"
                />
                <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                  Guide vocal {Math.round(guide * 100)}% · the original singer, softly
                </Txt>
                <Slider
                  value={guide}
                  onChange={(v) => {
                    setGuide(v);
                    engineMix(pitch, v, music);
                  }}
                  accessibilityLabel="Guide vocal"
                />
              </ScrollView>
            )}
            {chart.source === 'template' && (
              <Pressable onPress={improve} accessibilityRole="button">
                <Txt variant="caption" tone="white" style={styles.pitchNote}>
                  Basic chords · tap to get better ones
                </Txt>
              </Pressable>
            )}
          </View>
        </>
      )}

      {countIn > 0 && (
        <View style={styles.countIn} pointerEvents="none">
          <Txt variant="display" tone="white" style={{ fontSize: 96, lineHeight: 110 }}>
            {countIn}
          </Txt>
        </View>
      )}
      <SheetHost />
      <ToastHost bottomOffset={insets.bottom + 260} />
    </View>
  );
}

/** A lyric line with the chords to play above the words they start on. */
const ChordLine = memo(function ChordLine({
  index,
  line,
  spans,
  name,
  current,
  onPress,
  onLongPress,
  onLayout,
}: {
  index: number;
  line: KaraokeLine;
  spans: { start: number; end: number; chord: ChordId }[];
  name: (c: ChordId) => string;
  current: boolean;
  onPress: (i: number) => void;
  onLongPress: (i: number) => void;
  onLayout: (i: number, y: number) => void;
}) {
  const words = chordsOverLine(line, spans);
  return (
    <Pressable
      onLayout={(e) => onLayout(index, e.nativeEvent.layout.y)}
      onPress={() => onPress(index)}
      onLongPress={() => onLongPress(index)}
      style={[styles.line, current && styles.lineOn]}
      accessibilityRole="button"
      accessibilityHint="Play from this line. Long press to loop its bars"
    >
      {words.map((w, i) => (
        <View key={i} style={styles.word}>
          <Txt variant="callout" style={[styles.chordAbove, { opacity: w.chord === null ? 0 : 1 }]}>
            {w.chord === null ? '·' : name(w.chord)}
          </Txt>
          <Txt variant={current ? 'headline' : 'body'} tone="white" style={{ opacity: current ? 1 : 0.7 }}>
            {w.text}
          </Txt>
        </View>
      ))}
    </Pressable>
  );
});

const Sheet = memo(function Sheet({
  scrollRef,
  chart,
  lines,
  spans,
  name,
  current,
  onRow,
  onRowLong,
  onRowLayout,
}: {
  scrollRef: RefObject<ComponentRef<typeof ScrollView> | null>;
  chart: GuitarChart;
  lines: KaraokeLine[];
  spans: { start: number; end: number; chord: ChordId }[];
  name: (c: ChordId) => string;
  current: number;
  onRow: (i: number) => void;
  onRowLong: (i: number) => void;
  onRowLayout: (i: number, y: number) => void;
}) {
  return (
    <ScrollView ref={scrollRef} style={{ flex: 1 }} contentContainerStyle={styles.sheet}>
      {lines.length > 0 ? (
        lines.map((l, i) => (
          <ChordLine
            key={`${i}-${l.start}`}
            index={i}
            line={l}
            spans={spans}
            name={name}
            current={i === current}
            onLayout={onRowLayout}
            onPress={onRow}
            onLongPress={onRowLong}
          />
        ))
      ) : (
        <BarTimeline
          chart={chart}
          spans={spans}
          name={name}
          barIdx={current}
          onLayout={onRowLayout}
          onPress={onRow}
          onLongPress={onRowLong}
        />
      )}
    </ScrollView>
  );
});

/** Bars of four beats, the chord where it changes (no lyrics). */
function BarTimeline({
  chart,
  spans,
  name,
  barIdx,
  onPress,
  onLongPress,
  onLayout,
}: {
  chart: GuitarChart;
  spans: { start: number; end: number; chord: ChordId }[];
  name: (c: ChordId) => string;
  barIdx: number;
  onPress: (bar: number) => void;
  onLongPress: (bar: number) => void;
  onLayout: (bar: number, y: number) => void;
}) {
  const grid = barGrid(spans, chart.bars, chart.beats);
  return (
    <View style={styles.bars}>
      {grid.map((row, b) => (
        <Pressable
          key={b}
          onPress={() => onPress(b)}
          onLongPress={() => onLongPress(b)}
          onLayout={(e) => onLayout(b, e.nativeEvent.layout.y)}
          style={[styles.barCell, b === barIdx && styles.lineOn]}
          accessibilityRole="button"
          accessibilityLabel={`Bar ${b + 1}`}
        >
          {row.map((c, k) => (
            <Txt key={k} variant="callout" tone="white" style={{ flex: 1, fontWeight: '700', opacity: c === null ? 0.3 : 1 }}>
              {c === null ? '/' : name(c)}
            </Txt>
          ))}
        </Pressable>
      ))}
    </View>
  );
}

function Chip({
  icon,
  label,
  on,
  onPress,
}: {
  icon?: 'timer-outline' | 'refresh' | 'git-commit-outline' | 'options' | 'document-text-outline';
  label: string;
  on?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={[styles.chip, on && styles.chipOn]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={on === undefined ? undefined : { selected: on }}
    >
      {icon && <Ionicons name={icon} size={16} color="#fff" />}
      <Txt variant="callout" tone="white">
        {label}
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0F' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md, gap: space.sm },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    paddingHorizontal: space.xxl,
  },
  note: { opacity: 0.8, textAlign: 'center' },
  bar: {
    alignSelf: 'stretch',
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  barFill: { height: 6, borderRadius: 3, backgroundColor: '#fff' },
  nowRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
  label: { opacity: 0.7, letterSpacing: 1, marginBottom: space.xs },
  sounds: { opacity: 0.7, marginTop: space.xs, letterSpacing: 0 },
  strum: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 6,
    marginTop: space.lg,
    paddingHorizontal: space.lg,
  },
  slot: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  beat: {
    width: 52,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  slotOn: { backgroundColor: 'rgba(255,213,74,0.6)' },
  strumNote: { textAlign: 'center', opacity: 0.7, marginTop: space.xs, letterSpacing: 0 },
  sheet: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.xs },
  line: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: radius.md,
  },
  lineOn: { backgroundColor: 'rgba(255,255,255,0.1)' },
  word: { alignItems: 'flex-start' },
  chordAbove: { color: ACCENT, fontWeight: '800' },
  bars: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  barCell: {
    width: '48%',
    flexDirection: 'row',
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.15)',
  },
  controls: { paddingHorizontal: space.lg, paddingTop: space.sm, gap: space.sm },
  loopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,213,74,0.16)',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.25)',
    overflow: 'hidden',
  },
  progressFill: { height: 4, backgroundColor: '#fff' },
  times: { flexDirection: 'row', justifyContent: 'space-between' },
  time: { opacity: 0.7, letterSpacing: 0 },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  play: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tools: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  slotChord: { color: ACCENT, fontWeight: '800', letterSpacing: 0, minHeight: 16 },
  optLabel: { letterSpacing: 1, opacity: 0.6, fontWeight: '700', marginTop: space.xs },
  opts: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginBottom: space.xs },
  pitchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    height: 40,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  chipOn: { backgroundColor: 'rgba(255,213,74,0.4)' },
  mix: { gap: 2, paddingHorizontal: space.xs },
  pitchNote: { opacity: 0.7, textAlign: 'center', letterSpacing: 0 },
  countIn: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
});
