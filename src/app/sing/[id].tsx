import { Ionicons } from '@expo/vector-icons';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { userMessage } from '@/lib/errors';

import { openDb } from '@/db/client';
import { getTrack, type TrackRow } from '@/db/repos/library';
import { getLyrics } from '@/db/repos/lyrics';
import { useQuery, WITH_LYRICS } from '@/hooks/useQuery';
import { generateLyricsFlow } from '@/lyrics/generateFlow';
import {
  bestScore,
  getRecording,
  type Recording,
  type StudioAsset,
  type StudioMixSettings,
} from '@/db/repos/studio';
import { backdrop, type Palette } from '@/lib/color';
import { absUri, deleteQuietly } from '@/lib/paths';
import { MusicaStudio, type StudioRoute } from '@/native/studio';
import { pause as pausePlayer, restoreAudioMode } from '@/player/engine';
import { useLive } from '@/studio/live';
import { type KaraokeLine, lineAt } from '@/studio/melody';
import { loadSingPrefs, saveSingPrefs, type SingPrefs, studioModelInstalled } from '@/studio/model';
import { preparedAsset, setSinging, usePrepare, usePrepareEta } from '@/studio/prepare';
import { cancelQueued, queuePrepare } from '@/studio/queue';
import {
  type Backing,
  layerMix,
  newTakePath,
  prepareBacking,
  punchInRecording,
  saveTake,
} from '@/studio/recordings';
import { takeSpan } from '@/studio/layers';
import { punchRegion, punchSection } from '@/studio/punch';
import { linesFor } from '@/studio/lines';
import { measuredLatency } from '@/studio/latency';
import {
  isDuet,
  loadParts,
  OTHER_PART_GUIDE,
  type Part,
  partsFor,
  saveParts,
  setRecordingPart,
  type Singing,
  storedParts,
  sungBy,
} from '@/studio/parts';
import { PartsSheet } from '@/studio/ui/PartsSheet';
import {
  crossedEnd,
  loopSpan,
  mergeRanges,
  newPractice,
  nextPass,
  PASSES_PER_LOOP,
  type Practice,
  practiceGuide,
  rangeLabel,
} from '@/studio/practice';
import { takeReport, type TakeReport } from '@/studio/report';
import { ScoreKeeper, stars } from '@/studio/scoring';
import { TakeReportView } from '@/studio/ui/TakeReport';
import {
  defaultSection,
  endAtLine,
  isWholeSong,
  LEAD,
  longIntroEnd,
  longOutroStart,
  clampSection,
  linesWithin,
  type Section,
  startAtLine,
  wholeSong,
} from '@/studio/section';
import { measureTakeDelay } from '@/studio/align';
import { KaraokeLyrics } from '@/studio/ui/KaraokeLyrics';
import { LinesSheet } from '@/studio/ui/LinesSheet';
import { MixSheet } from '@/studio/ui/MixSheet';
import { NotesLane } from '@/studio/ui/NotesLane';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Button, fmtTime, haptic, IconButton, PressableScale, Txt } from '@/ui/primitives';
import { confirm, SheetHost, showActions } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

type Phase = 'loading' | 'preparing' | 'layering' | 'ready' | 'error';

interface Pending {
  path: string;
  songStart: number;
  takeSeconds: number;
  latencyMs: number;
  onSpeaker: boolean;
  /** Null when singing over a recording (no scoring there). */
  score: number | null;
  lineScores: (number | null)[];
  report: TakeReport | null;
}

const STAGE_LABEL = {
  separate: 'Separating the singer from the music…',
  melody: 'Finding the melody…',
  words: 'Timing the words…',
} as const;

export default function Sing() {
  const {
    id,
    over,
    practice: practiceParam,
    punch,
    part: partParam,
  } = useLocalSearchParams<{
    id: string;
    /** Duets: the part to sing ("Sing the other part"). */
    part?: string;
    over?: string;
    /** Punch-in: re-sing a line of this recording. */
    punch?: string;
    /** "Practice these" from a recording: line indexes to loop, e.g. "3,4,9". */
    practice?: string;
  }>();
  const trackId = Number(id);
  // Singing over this recording (vocal layering).
  const overId = over ? Number(over) : null;
  const punchId = punch ? Number(punch) : null;
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const [track, setTrack] = useState<TrackRow | null>(null);
  const [asset, setAsset] = useState<StudioAsset | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  // This song's place in the karaoke queue (prepared in the background; you can leave).
  const mine = usePrepare((st) => st.current?.trackId === trackId);
  const stage = usePrepare((st) => (st.current?.trackId === trackId ? st.stage : null));
  const progress = usePrepare((st) => (st.current?.trackId === trackId ? st.progress : 0));
  const ahead = usePrepare((st) => {
    const i = st.queue.findIndex((q) => q.trackId === trackId);
    return i < 0 ? -1 : i + (st.current ? 1 : 0);
  });
  const waiting = mine || ahead >= 0;
  const eta = usePrepareEta(trackId);
  const [lines, setLines] = useState<KaraokeLine[]>([]);
  const [duration, setDuration] = useState(0);
  const [prefs, setPrefs] = useState<SingPrefs | null>(null);
  const [key, setKey] = useState(0);
  const [route, setRoute] = useState<StudioRoute | null>(null);
  // Mic access (asked on the first Record, not on opening: practice doesn't need it).
  const micRef = useRef(false);
  const setMic = (ok: boolean) => {
    micRef.current = ok;
  };
  const [recording, setRecording] = useState<string | null>(null);
  const [countIn, setCountIn] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  // Personal best for this song before this visit's takes (null: none yet).
  const [best, setBest] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  // Why saving (or putting a re-sung line in) failed, shown in the take summary.
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [mixOpen, setMixOpen] = useState(false);
  const [linesOpen, setLinesOpen] = useState(false);
  // What Record records (and practice plays up to); long intros/endings are left out by default.
  const [section, setSectionState] = useState<Section | null>(null);
  const sectionRef = useRef<Section | null>(null);
  const lastPos = useRef(0);
  // Over a recording: only the stretch of the song it covers can be sung over.
  const limitRef = useRef<Section | null>(null);
  const setSection = useCallback((sec: Section) => {
    const s = limitRef.current ? clampSection(sec, limitRef.current) : sec;
    sectionRef.current = s;
    setSectionState(s);
  }, []);
  const playing = useLive((s) => s.playing);
  const position = useLive((s) => Math.floor(s.position));
  const score = useLive((s) => s.score);
  const scorer = useRef<ScoreKeeper | null>(null);
  const keyRef = useRef(0);
  const recordingRef = useRef<string | null>(null);
  // Recording over the phone speaker: the mic hears the song, so the guide singer is kept out.
  const speakerTake = useRef(false);
  const mixRef = useRef<StudioMixSettings | null>(null);
  const instrumentalRef = useRef<string | null>(null);
  const loaded = useRef(false);
  const mounted = useRef(true);
  // The recording being sung over, mixed into a backing (vocal layering).
  const [layer, setLayer] = useState<Backing | null>(null);
  // Punch-in: the recording a line is re-sung on, and that line.
  const [punchRec, setPunchRec] = useState<Recording | null>(null);
  const punchRef = useRef<Recording | null>(null);
  const [punchLine, setPunchLineState] = useState<number | null>(null);
  // Duets: each line's part, the part you sing, and whether the other part's line is playing.
  const [parts, setPartsState] = useState<Part[]>([]);
  const [singing, setSingingState] = useState<Singing>(null);
  const [partsOpen, setPartsOpen] = useState(false);
  const partsRef = useRef<Part[]>([]);
  const singingRef = useRef<Singing>(null);
  const otherLineRef = useRef(false);
  const punchLineRef = useRef<number | null>(null);
  const layerRef = useRef<Backing | null>(null);
  // Practice loop (a line or lines over and over, with a count-in).
  const [practice, setPracticeState] = useState<Practice | null>(null);
  const practiceRef = useRef<Practice | null>(null);
  const linesRef = useRef<KaraokeLine[]>([]);
  const durationRef = useRef(0);
  // Bumped to stop a count-in that's under way (closing the loop, recording, leaving).
  const countRun = useRef(0);

  const mix: StudioMixSettings | null = prefs ? { ...prefs, key } : null;
  useEffect(() => {
    mixRef.current = mix;
    instrumentalRef.current = layerRef.current?.uri ?? (asset && absUri(asset.instrumentalPath)) ?? null;
    linesRef.current = lines;
    durationRef.current = duration;
  });

  /**
   * What the phone plays: over a recording the backing is already in its key (and may have the
   * guide in it); no guide vocal while a take is recorded on the speaker; in a "learn it" loop
   * the guide fades pass by pass.
   */
  const engineMix = (m: StudioMixSettings): StudioMixSettings => {
    const l = layerRef.current;
    const base = l ? layerMix(m, l.guideBaked) : m;
    if (recordingRef.current && speakerTake.current) return { ...base, guide: 0 };
    // Duet: the original singer carries the other part's lines.
    if (otherLineRef.current && !l?.guideBaked)
      return { ...base, guide: Math.max(base.guide, OTHER_PART_GUIDE) };
    const p = practiceRef.current;
    return p && !(l?.guideBaked) ? { ...base, guide: practiceGuide(p, base.guide) } : base;
  };

  // ---------- Load / prepare ----------

  const start = useCallback(
    async (t: TrackRow, a: StudioAsset, backing: Backing | null) => {
      const studio = MusicaStudio!;
      await pausePlayer();
      // Practice doesn't need the mic: it's asked for on the first Record.
      const perm = await getRecordingPermissionsAsync().catch(() => null);
      micRef.current = !!perm?.granted;
      const p = await loadSingPrefs();
      const r = await studio.load(backing?.uri ?? absUri(a.instrumentalPath)!, absUri(a.vocalsPath)!);
      // Closed while loading: the cleanup below ran before there was anything to unload.
      if (!mounted.current) {
        studio.unload();
        return;
      }
      loaded.current = true;
      // A layer is sung in the key of the take under it.
      const k = backing?.base.mix.key ?? punchRef.current?.mix.key ?? 0;
      setKey(k);
      keyRef.current = k;
      studio.setMix(backing ? layerMix({ ...p, key: k }, backing.guideBaked) : { ...p, key: k });
      studio.setMonitor(p.monitor);
      setPrefs(p);
      setDuration(r.duration);
      setRoute(studio.route());
      const kl = await linesFor(t.id, a, r.duration);
      setLines(kl);
      const ps = partsFor(kl, await loadParts(t.id));
      partsRef.current = ps;
      setPartsState(ps);
      const sp: Singing =
        isDuet(ps) && (partParam === 'A' || partParam === 'B') ? partParam : null;
      singingRef.current = sp;
      setSingingState(sp);
      const limit = limitRef.current;
      setSection(limit ?? defaultSection(kl, r.duration));
      // Singing over a recording isn't scored (harmonies and ad-libs aren't the melody).
      scorer.current = limit ? null : new ScoreKeeper(a.melody, kl);
      scorer.current?.only(sp ? ps.map((x) => sungBy(x, sp)) : null);
      if (limit) studio.seek(limit.start);
      const p0 = limit ? null : practiceFromRef.current(kl, r.duration);
      const loop0 = p0 && loopSpan(p0, kl, r.duration);
      if (p0 && loop0) {
        practiceRef.current = p0;
        setPracticeState(p0);
        studio.seek(loop0.start);
      }
      useLive.setState({
        position: loop0?.start ?? limit?.start ?? 0,
        playing: false,
        pitch: 0,
        level: 0,
        onPitch: null,
        score: null,
      });
      setBest(limit ? null : await bestScore(await openDb(), t.id));
      setPhase('ready');
    },
    [setSection, partParam],
  );

  /** Over a recording, it's first mixed into a backing to sing along to. */
  const begin = useCallback(
    async (t: TrackRow, a: StudioAsset) => {
      let backing: Backing | null = null;
      if (overId !== null) {
        setPhase('layering');
        const base = await getRecording(await openDb(), overId);
        if (!base || base.trackId !== t.id) throw new Error('That recording is no longer here');
        backing = await prepareBacking(base, a);
        if (!mounted.current) {
          deleteQuietly(backing.uri);
          return;
        }
        layerRef.current = backing;
        limitRef.current = takeSpan(backing.base);
        setLayer(backing);
      } else if (punchId !== null) {
        const rec = await getRecording(await openDb(), punchId);
        if (!rec || rec.trackId !== t.id) throw new Error('That recording is no longer here');
        if (rec.backingPath) throw new Error('Lines can be re-sung on a first take, not on a layer');
        punchRef.current = rec;
        limitRef.current = takeSpan(rec);
        setPunchRec(rec);
      }
      await start(t, a, backing);
    },
    [overId, punchId, start],
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        if (!MusicaStudio) throw new Error('Install the latest musica build to use Studio');
        const t = await getTrack(await openDb(), trackId);
        if (!t) throw new Error('Song not found');
        if (!alive) return;
        setTrack(t);
        const a = await preparedAsset(t.id);
        if (!a) {
          if (!studioModelInstalled())
            throw new Error('Download the Studio model in Settings → Studio first');
          await queuePrepare(t);
          if (alive) setPhase('preparing');
          return;
        }
        if (!alive) return;
        setAsset(a);
        await begin(t, a);
      } catch (e) {
        if (!alive) return;
        setError(userMessage(e, 'Something went wrong getting this song ready'));
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [trackId, begin]);

  // Prepared in the background: start when it's ready (or say it didn't work out).
  useEffect(() => {
    if (phase !== 'preparing' || waiting || !track) return;
    let alive = true;
    void (async () => {
      const a = await preparedAsset(track.id);
      if (!alive) return;
      if (!a) {
        setError("Couldn't get this song ready");
        setPhase('error');
        return;
      }
      setAsset(a);
      setPhase('loading');
      await begin(track, a).catch((e) => {
        setError(userMessage(e, 'Something went wrong getting this song ready'));
        setPhase('error');
      });
    })();
    return () => {
      alive = false;
    };
  }, [phase, waiting, track, begin]);

  // Lyrics added from here (Get lyrics, Write & sync): sing along to them straight away.
  const { data: lyricsStamp } = useQuery(
    async (db) => (await getLyrics(db, trackId))?.content ?? '',
    [trackId],
    { on: WITH_LYRICS },
  );
  useEffect(() => {
    if (phase !== 'ready' || !asset || !duration || lines.length || !lyricsStamp) return;
    let alive = true;
    void linesFor(trackId, asset, duration).then((kl) => {
      if (!alive || !kl.length) return;
      setLines(kl);
      if (!limitRef.current) {
        setSection(defaultSection(kl, duration));
        scorer.current = new ScoreKeeper(asset.melody, kl);
      }
    });
    return () => {
      alive = false;
    };
  }, [lyricsStamp, phase, asset, duration, lines.length, trackId, setSection]);

  // Opened with "Practice these" from a recording: loop its weakest lines (press Practice to go).
  const practiceFrom = (kl: KaraokeLine[], dur: number): Practice | null => {
    const picked = (practiceParam ?? '')
      .split(',')
      .filter(Boolean)
      .map(Number)
      .filter((i) => Number.isInteger(i) && i >= 0 && i < kl.length);
    if (!picked.length) return null;
    const p = newPractice(mergeRanges(picked), false, true);
    return loopSpan(p, kl, dur) ? p : null;
  };
  const practiceFromRef = useRef(practiceFrom);
  useEffect(() => {
    practiceFromRef.current = practiceFrom;
  });

  // Engine events.
  useEffect(() => {
    const studio = MusicaStudio;
    if (!studio || phase !== 'ready') return;
    const tick = studio.addListener('onTick', (e) => {
      const prev = useLive.getState();
      let onPitch: boolean | null = null;
      if (e.playing && e.position > prev.position && scorer.current)
        onPitch = scorer.current.add(e.position, e.pitch, keyRef.current);
      useLive.setState({
        position: e.position,
        playing: e.playing,
        pitch: e.pitch,
        level: e.level,
        onPitch,
        score: scorer.current?.started ? scorer.current.score : null,
      });
      // The end of the chosen section: a take finishes there, practice stops.
      const sec = sectionRef.current;
      const before = lastPos.current;
      lastPos.current = e.position;
      partTick.current(e.position);
      if (practiceRef.current && !recordingRef.current) {
        if (e.playing) loopTick.current(before, e.position);
        return;
      }
      if (sec && e.playing && e.position >= sec.end) {
        if (recordingRef.current) void finishTake();
        else if (before < sec.end && sec.end - before < 1) studio.pause();
      }
    });
    const ended = studio.addListener('onEnded', () => {
      if (recordingRef.current) void finishTake();
    });
    // An alarm, a call or another app took the audio: keep what was sung so far.
    const interrupted = studio.addListener('onInterrupted', () => {
      if (recordingRef.current) {
        toast('Recording stopped: another app took the audio', 'alert-circle');
        void finishTake();
      } else toast('Paused: another app took the audio', 'pause');
    });
    return () => {
      tick.remove();
      ended.remove();
      interrupted.remove();
    };
  }, [phase]);

  // Headphones plugged in / out.
  useEffect(() => {
    if (phase !== 'ready') return;
    const timer = setInterval(() => {
      const r = MusicaStudio?.route() ?? null;
      setRoute(r);
      // Headphones unplugged mid-take: from now on the mic hears the speaker.
      if (recordingRef.current && !speakerTake.current && onSpeaker(r)) {
        speakerTake.current = true;
        if (mixRef.current) MusicaStudio?.setMix(engineMix(mixRef.current));
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [phase]);

  // Leaving: stop everything and hand the audio back to the player.
  useEffect(() => {
    mounted.current = true;
    setSinging(true);
    return () => {
      mounted.current = false;
      setSinging(false);
      const studio = MusicaStudio;
      if (recordingRef.current) {
        const path = recordingRef.current;
        void studio
          ?.stopRecording()
          .then(() => deleteQuietly(path))
          .catch(() => {});
      }
      if (loaded.current) studio?.unload();
      // A backing that wasn't kept with a new layer.
      if (layerRef.current) deleteQuietly(layerRef.current.uri);
      void restoreAudioMode();
    };
  }, []);

  // ---------- Controls ----------

  const updateMix = (next: StudioMixSettings) => {
    const { key: _k, ...levels } = next;
    const p: SingPrefs = { ...(prefs as SingPrefs), ...levels };
    setPrefs(p);
    MusicaStudio?.setMix(engineMix(next));
  };

  const changeKey = (delta: number) => {
    const k = Math.max(-12, Math.min(12, key + delta));
    if (k === key) return;
    haptic.tap();
    setKey(k);
    keyRef.current = k;
    if (prefs) MusicaStudio?.setMix(engineMix({ ...prefs, key: k }));
  };

  const togglePlay = () => {
    const studio = MusicaStudio;
    if (!studio) return;
    // A loop's count-in: Pause stops it (the pass doesn't start).
    if (countIn && practiceRef.current) {
      stopCount();
      studio.pause();
      return;
    }
    if (countIn) return;
    if (playing) studio.pause();
    else if (practiceRef.current) {
      // Looping: carry on, or start the pass over when outside the loop.
      const loop = loopSpan(practiceRef.current, lines, duration);
      const pos = useLive.getState().position;
      if (loop && (pos < loop.start - 0.5 || pos >= loop.end - 0.3)) void runPass(practiceRef.current);
      else studio.play();
    } else {
      const end = Math.min(section?.end ?? duration, duration);
      const pos = useLive.getState().position;
      const limit = limitRef.current;
      const outside = !!limit && (pos < limit.start - 0.5 || pos > limit.end);
      if (duration && (outside || pos >= duration - 0.5 || Math.abs(pos - end) < 0.75)) {
        studio.seek(section?.start ?? 0);
        scorer.current?.reset();
      }
      studio.play();
    }
  };

  const restart = () => {
    if (recording) return;
    if (practiceRef.current) {
      void runPass(practiceRef.current);
      return;
    }
    const start = section?.start ?? 0;
    MusicaStudio?.seek(start);
    scorer.current?.reset();
    useLive.setState({ position: start, score: null });
  };

  /** Jump to a point of the song (not while recording: a take is one continuous stretch). */
  const jump = (seconds: number) => {
    if (recording || countIn) return;
    haptic.tap();
    const limit = limitRef.current;
    const to = limit
      ? Math.min(limit.end - 1, Math.max(limit.start, seconds))
      : Math.max(0, seconds);
    MusicaStudio?.seek(to);
    useLive.setState({ position: to });
  };

  const lineText = (i: number) => lines[i]?.words.map((w) => w.text).join(' ') ?? '';

  /** Punch-in: picks the line to re-sing; Record then plays a few seconds before it and records it. */
  const choosePunchLine = (i: number) => {
    const line = lines[i];
    const limit = limitRef.current;
    if (!line || recording || countIn) return;
    if (limit && !linesWithin([line], limit).length) {
      toast('That line is outside your take', 'information-circle');
      return;
    }
    haptic.tap();
    punchLineRef.current = i;
    setPunchLineState(i);
    const sec = punchSection(line, duration);
    setSection(sec);
    MusicaStudio?.pause();
    MusicaStudio?.seek(sectionRef.current?.start ?? sec.start);
    useLive.setState({ position: sectionRef.current?.start ?? sec.start });
  };

  /** Punch-in: splices the re-sung line into the recording and opens it. */
  const applyPunch = async () => {
    const rec = punchRef.current;
    const li = punchLineRef.current;
    const line = li === null ? undefined : lines[li];
    if (!pending || !rec || !line) return;
    setSaving(true);
    setSummaryError(null);
    try {
      await punchInRecording(
        rec.id,
        {
          voiceUri: pending.path,
          songStart: pending.songStart,
          latencyMs: pending.latencyMs,
          takeSeconds: pending.takeSeconds,
        },
        punchRegion(line),
      );
      if (prefs) void saveSingPrefs(prefs);
      setPending(null);
      toast(`Line ${li! + 1} re-sung. Undo is on the recording`, 'checkmark-circle');
      router.replace(`/recording/${rec.id}`);
    } catch (e) {
      // The summary is a separate window: a toast would be hidden behind it.
      setSummaryError(userMessage(e, 'Couldn’t put the line in'));
    } finally {
      setSaving(false);
    }
  };

  // ---------- Practice loop ----------

  /** 3-2-1 (with a tap on each beat); false if it was stopped meanwhile. */
  const countDown = async (): Promise<boolean> => {
    const run = ++countRun.current;
    for (const n of [3, 2, 1]) {
      if (run !== countRun.current || !mounted.current) return false;
      setCountIn(n);
      haptic.tap();
      await new Promise((r) => setTimeout(r, 600));
    }
    setCountIn(0);
    return run === countRun.current && mounted.current;
  };

  const stopCount = () => {
    countRun.current++;
    setCountIn(0);
  };

  const applyPractice = (p: Practice | null) => {
    practiceRef.current = p;
    setPracticeState(p);
    if (mixRef.current) MusicaStudio?.setMix(engineMix(mixRef.current));
  };

  /** Plays the loop playing now from its start (after the count-in when it's on). */
  const runPass = async (p: Practice) => {
    const studio = MusicaStudio;
    const loop = loopSpan(p, linesRef.current, durationRef.current);
    if (!studio || !loop) return;
    studio.pause();
    studio.seek(loop.start);
    lastPos.current = loop.start;
    useLive.setState({ position: loop.start });
    if (p.countIn && !(await countDown())) return;
    if (practiceRef.current !== p) return;
    studio.play();
  };

  const startPractice = (p: Practice) => {
    if (recordingRef.current) return;
    haptic.impact();
    stopCount();
    applyPractice(p);
    void runPass(p);
  };

  const stopPractice = () => {
    stopCount();
    applyPractice(null);
  };

  // ---------- Duet parts ----------

  /** Raises the guide while the other part's line plays (read from the tick listener). */
  const partTick = useRef<(pos: number) => void>(() => {});
  useEffect(() => {
    partTick.current = (pos) => {
      const s = singingRef.current;
      const li = s ? lineAt(linesRef.current, pos) : -1;
      const p = li >= 0 ? partsRef.current[li] : undefined;
      const other = !!s && !!p && !sungBy(p, s);
      if (other === otherLineRef.current) return;
      otherLineRef.current = other;
      if (mixRef.current) MusicaStudio?.setMix(engineMix(mixRef.current));
    };
  });

  const changeParts = (next: Part[]) => {
    partsRef.current = next;
    setPartsState(next);
    void saveParts(trackId, storedParts(lines, next));
    // A part that's no longer in the song can't be sung.
    changeSinging(isDuet(next) ? singingRef.current : null, next);
  };

  const changeSinging = (s: Singing, ps: Part[] = partsRef.current) => {
    singingRef.current = s;
    setSingingState(s);
    scorer.current?.only(s ? ps.map((x) => sungBy(x, s)) : null);
    otherLineRef.current = false;
    partTick.current(useLive.getState().position);
    if (mixRef.current) MusicaStudio?.setMix(engineMix(mixRef.current));
  };

  // Read from the engine's tick listener, so it always sees the latest loop.
  const loopTick = useRef<(before: number, now: number) => void>(() => {});
  useEffect(() => {
    loopTick.current = (before, now) => {
      const p = practiceRef.current;
      const loop = p && loopSpan(p, linesRef.current, durationRef.current);
      if (!p || !loop || !crossedEnd(before, now, loop)) return;
      const next = nextPass(p);
      applyPractice(next);
      void runPass(next);
    };
  });

  const togglePracticeOption = (opt: 'learn' | 'countIn') => {
    const p = practiceRef.current;
    if (!p) return;
    haptic.tap();
    applyPractice({ ...p, [opt]: !p[opt], ...(opt === 'learn' ? { pass: 0 } : {}) });
  };

  const lineActions = (i: number) => {
    const line = lines[i];
    if (!line || !section || recording) return;
    const limit = limitRef.current;
    if (limit && !linesWithin([line], limit).length) {
      toast('That line is outside your take', 'information-circle');
      return;
    }
    const looping = practiceRef.current;
    const one = looping?.ranges.length === 1 ? looping.ranges[0]! : null;
    showActions({
      title: lineText(i),
      actions: [
        ...(punchRef.current
          ? [
              {
                label: 'Re-sing this line',
                icon: 'mic-outline' as const,
                onPress: () => choosePunchLine(i),
              },
            ]
          : []),
        {
          label: 'Loop this line',
          icon: 'repeat',
          onPress: () => startPractice(newPractice([[i, i]], looping?.learn, looping?.countIn)),
        },
        ...(one && (i < one[0] || i > one[1])
          ? [
              {
                label: i > one[1] ? 'Loop up to this line' : 'Loop from this line',
                icon: 'git-compare-outline' as const,
                onPress: () =>
                  startPractice(
                    newPractice(
                      [[Math.min(i, one[0]), Math.max(i, one[1])]],
                      looping?.learn,
                      looping?.countIn,
                    ),
                  ),
              },
            ]
          : []),
        { label: 'Sing from here', icon: 'play-outline', onPress: () => jump(line.start - 1) },
        {
          label: 'Start recording here',
          icon: 'enter-outline',
          onPress: () => {
            const next = startAtLine(section, line, duration);
            setSection(next);
            jump(next.start);
          },
        },
        {
          label: 'End recording here',
          icon: 'exit-outline',
          onPress: () => setSection(endAtLine(section, line, duration)),
        },
      ],
    });
  };

  const sectionMenu = () => {
    if (!section || recording) return;
    const limit = limitRef.current;
    if (limit) {
      showActions({
        title: 'What to record',
        subtitle: 'A new voice is recorded within your take.',
        actions: [
          {
            label: 'Your whole take',
            icon: 'layers-outline',
            selected: section.start === limit.start && section.end === limit.end,
            onPress: () => setSection(limit),
          },
          ...(linesWithin(lines, limit).length
            ? [
                {
                  label: 'Choose lines…',
                  icon: 'list-outline' as const,
                  onPress: () => setLinesOpen(true),
                },
              ]
            : []),
        ],
      });
      return;
    }
    const trimmed = defaultSection(lines, duration);
    showActions({
      title: 'What to record',
      subtitle: 'Record counts in, then records this part of the song.',
      actions: [
        {
          label: 'Whole song',
          icon: 'musical-notes-outline',
          selected: isWholeSong(section, duration),
          onPress: () => setSection(wholeSong(duration)),
        },
        ...(!isWholeSong(trimmed, duration)
          ? [
              {
                label: 'Skip the intro & ending music',
                icon: 'cut-outline' as const,
                selected: section.start === trimmed.start && section.end === trimmed.end,
                onPress: () => setSection(trimmed),
              },
            ]
          : []),
        ...(lines.length
          ? [
              {
                label: 'Choose lines…',
                icon: 'list-outline' as const,
                onPress: () => setLinesOpen(true),
              },
            ]
          : []),
      ],
    });
  };

  const seekTo = (fraction: number) => {
    if (recording || !duration) return;
    MusicaStudio?.seek(fraction * duration);
  };

  async function finishTake() {
    const studio = MusicaStudio;
    const path = recordingRef.current;
    if (!studio || !path) return;
    recordingRef.current = null;
    const wasOnSpeaker = speakerTake.current;
    speakerTake.current = false;
    setRecording(null);
    studio.pause();
    if (wasOnSpeaker && mixRef.current) studio.setMix(mixRef.current);
    try {
      const r = await studio.stopRecording();
      if (r.duration < 2) {
        deleteQuietly(path);
        toast('Too short to keep', 'mic-off');
        return;
      }
      // On the speaker the mic also caught the song, which shows the take's real delay.
      const measured =
        wasOnSpeaker && instrumentalRef.current
          ? await measureTakeDelay(path, instrumentalRef.current, r.songStart)
          : null;
      setPending({
        path,
        songStart: r.songStart,
        takeSeconds: r.duration,
        // Measured on this take (speaker), else this output's timing check, else what's reported.
        latencyMs: measured ?? (await measuredLatency(studio.route())) ?? r.latencyMs,
        onSpeaker: wasOnSpeaker,
        score: scorer.current ? scorer.current.score : null,
        lineScores: scorer.current?.lineScores() ?? [],
        report: scorer.current
          ? takeReport(scorer.current.lineScores(), scorer.current.stats())
          : null,
      });
    } catch (e) {
      deleteQuietly(path);
      toast(userMessage(e, 'Recording failed. Try again'), 'alert-circle');
    }
  }

  /** The first Record asks for the mic, saying why; once allowed, it records straight away. */
  const askForMic = () => {
    void (async () => {
      const cur = await getRecordingPermissionsAsync().catch(() => null);
      if (cur?.granted) {
        setMic(true);
        void record();
        return;
      }
      if (cur && !cur.canAskAgain) {
        toast('Allow microphone access for musica in Settings to record', 'mic-off');
        return;
      }
      confirm({
        title: 'Record your voice?',
        message:
          'musica uses the microphone to score your singing and save your take. It stays on this phone.',
        confirm: 'Continue',
        onConfirm: async () => {
          const perm = await requestRecordingPermissionsAsync().catch(() => null);
          setMic(!!perm?.granted);
          if (perm?.granted) void record();
          else toast('Allow microphone access for musica in Settings to record', 'mic-off');
        },
      });
    })();
  };

  /** Record takes the chosen section (by default the song without a long intro/ending) after a count-in. */
  const record = async () => {
    const studio = MusicaStudio;
    // A loop's count-in doesn't block Record: the loop stops and the take counts in.
    if (!studio || (countIn && !practiceRef.current)) return;
    if (recording) return finishTake();
    if (punchRef.current && punchLineRef.current === null) {
      toast('Tap the line you want to re-sing first', 'hand-left-outline');
      return;
    }
    if (!micRef.current) {
      askForMic();
      return;
    }
    const speaker = onSpeaker(studio.route());
    if (speaker)
      toast(
        prefs?.guide
          ? 'On the speaker the guide vocal is muted while recording, so the mic doesn’t catch the singer. Use headphones to hear it.'
          : 'Tip: with headphones only your voice is recorded',
        'headset',
      );
    else if (studio.route().bluetooth && (await measuredLatency(studio.route())) === null)
      toast(
        'On Bluetooth your voice may land late. Check timing for it in Settings → Studio',
        'bluetooth',
      );
    haptic.impact();
    if (practiceRef.current) stopPractice();
    const from = sectionRef.current?.start ?? 0;
    studio.pause();
    studio.seek(from);
    scorer.current?.reset();
    useLive.setState({ position: from, score: null });
    for (const n of [3, 2, 1]) {
      setCountIn(n);
      await new Promise((r) => setTimeout(r, 700));
    }
    setCountIn(0);
    const path = newTakePath();
    try {
      await studio.startRecording(path);
    } catch (e) {
      toast(userMessage(e, 'Can’t record right now. Check microphone access'), 'alert-circle');
      return;
    }
    recordingRef.current = path;
    speakerTake.current = speaker;
    if (speaker && mixRef.current) studio.setMix(engineMix(mixRef.current));
    setRecording(path);
    studio.play();
  };

  const close = () => {
    // A take worth keeping: stop it and show the summary (Save / Sing again / Discard).
    const sung = useLive.getState().position - (sectionRef.current?.start ?? 0);
    if (recording && !pending && sung > 10) {
      showActions({
        title: 'Stop and save?',
        subtitle: `You’ve sung ${fmtTime(sung)} of this take.`,
        actions: [
          {
            label: 'Stop & keep this take',
            icon: 'checkmark-circle-outline',
            onPress: () => void finishTake(),
          },
          {
            label: 'Discard and leave',
            icon: 'trash-outline',
            destructive: true,
            onPress: () => router.back(),
          },
        ],
      });
      return;
    }
    if (recording || pending) {
      confirm({
        title: 'Discard this take?',
        message: 'Your recording won’t be saved.',
        confirm: 'Discard',
        destructive: true,
        onConfirm: () => {
          if (pending) deleteQuietly(pending.path);
          router.back();
        },
      });
      return;
    }
    if (prefs) void saveSingPrefs(prefs);
    router.back();
  };

  /** Saves the take; then opens it, or with `practiceLines` stays here and loops those lines. */
  const keep = async (practiceLines?: number[]) => {
    if (!pending || !track || !asset || !mix) return;
    setSaving(true);
    try {
      const recId = await saveTake({
        track,
        asset,
        voiceUri: pending.path,
        songStart: pending.songStart,
        takeSeconds: pending.takeSeconds,
        latencyMs: pending.latencyMs,
        onSpeaker: pending.onSpeaker,
        mix,
        score: pending.score,
        lineScores: pending.score === null ? null : pending.lineScores,
        layer,
      });
      if (singingRef.current && !layer) await setRecordingPart(recId, singingRef.current);
      // The backing moved into the library with the new recording.
      layerRef.current = null;
      if (prefs) void saveSingPrefs(prefs);
      setPending(null);
      if (pending.score !== null) setBest((b) => Math.max(b ?? 0, pending.score ?? 0));
      if (practiceLines?.length && !layer) {
        toast('Saved to My recordings', 'checkmark-circle', {
          label: 'Open',
          onPress: () => router.replace(`/recording/${recId}`),
        });
        startPractice(newPractice(mergeRanges(practiceLines), false, true));
        return;
      }
      toast('Saved to My recordings', 'checkmark-circle');
      router.replace(`/recording/${recId}`);
    } catch (e) {
      setSummaryError(userMessage(e, 'Couldn’t save the recording'));
    } finally {
      setSaving(false);
    }
  };

  const discard = (again: boolean) => {
    setSummaryError(null);
    if (pending) deleteQuietly(pending.path);
    setPending(null);
    if (again) restart();
  };

  // ---------- UI ----------

  let palette: Palette | null = null;
  try {
    palette = track?.palette ? (JSON.parse(track.palette) as Palette) : null;
  } catch {
    palette = null;
  }
  const tint = backdrop(palette?.base ?? '#2A2350', true);
  const intro = longIntroEnd(lines);
  const outro = longOutroStart(lines, duration);
  const accent = '#FFD54A';

  return (
    <View style={styles.root}>
      <LinearGradient colors={[tint, '#0B0B0F']} style={StyleSheet.absoluteFill} />
      {track?.artwork && (
        <Image
          source={{ uri: absUri(track.artwork) }}
          style={[StyleSheet.absoluteFill, { opacity: 0.18 }]}
          blurRadius={60}
        />
      )}
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton name="chevron-down" label="Close" color="#fff" onPress={close} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Txt variant="headline" tone="white" numberOfLines={1}>
            {track?.title ?? ''}
          </Txt>
          <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.7 }}>
            {layer
              ? `Singing over your take · voice ${layer.base.layers + 1}`
              : punchRec
                ? 'Re-sing a line of your take'
                : singing
                  ? `Singing part ${singing} · ${track?.artist ?? ''}`
              : (track?.artist ?? '')}
          </Txt>
        </View>
        {layer || overId !== null || punchId !== null ? (
          <View style={{ minWidth: 56 }} />
        ) : (
          <View
            style={styles.scoreBadge}
            accessibilityLabel={score === null ? 'No score yet' : `Score ${score}`}
          >
            <Txt variant="caption" tone="white" style={{ opacity: 0.7, letterSpacing: 0 }}>
              SCORE
            </Txt>
            <Txt variant="headline" tone="white">
              {phase === 'ready' && score !== null ? score : '–'}
            </Txt>
          </View>
        )}
      </View>

      {phase === 'loading' && (
        <View style={styles.center} accessibilityLiveRegion="polite">
          <ActivityIndicator color="#fff" />
          <Txt variant="headline" tone="white" style={{ textAlign: 'center' }}>
            Loading the backing track…
          </Txt>
          <Txt variant="subhead" tone="white" style={{ opacity: 0.75, textAlign: 'center' }}>
            The music and the guide vocal are loaded into the karaoke player.
          </Txt>
        </View>
      )}

      {phase === 'layering' && (
        <View style={styles.center}>
          <Ionicons name="layers" size={44} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            Getting your take ready
          </Txt>
          <Txt variant="subhead" tone="white" style={{ opacity: 0.75, textAlign: 'center' }}>
            Mixing your recording with the whole song, so you can sing another voice over it.
          </Txt>
          <ActivityIndicator color="#fff" />
        </View>
      )}

      {phase === 'preparing' && (
        <View style={styles.center}>
          <Ionicons name="mic" size={44} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            Getting this song ready
          </Txt>
          <Txt variant="subhead" tone="white" style={{ opacity: 0.75, textAlign: 'center' }}>
            {mine
              ? `${stage ? STAGE_LABEL[stage] : 'Starting…'} `
              : ahead > 0
                ? `Waiting for ${ahead} song${ahead > 1 ? 's' : ''} ahead. `
                : ''}
            You don’t need to wait here: keep listening, and musica lets you know when it’s ready.
          </Txt>
          {mine && (
            <>
              <View style={styles.bar}>
                <View style={[styles.barFill, { width: `${Math.max(3, progress * 100)}%` }]} />
              </View>
              <Txt variant="caption" tone="white" style={{ opacity: 0.7 }}>
                {[`${Math.round(progress * 100)}%`, eta].filter(Boolean).join(' · ')}
              </Txt>
            </>
          )}
          <Button title="Keep listening" icon="musical-notes" onPress={() => router.back()} />
          <Button
            title="Cancel"
            kind="ghost"
            onDark
            onPress={() => {
              void cancelQueued(trackId);
              router.back();
            }}
          />
        </View>
      )}

      {phase === 'error' && (
        <View style={styles.center}>
          <Ionicons name="alert-circle" size={44} color="#fff" />
          <Txt variant="headline" tone="white" style={{ textAlign: 'center' }}>
            {error === 'Cancelled' ? 'Stopped' : error}
          </Txt>
          <Button title="Close" kind="secondary" onDark onPress={() => router.back()} />
        </View>
      )}

      {phase === 'ready' && asset && mix && (
        <>
          <View style={styles.lyrics}>
            <KaraokeLyrics
              lines={lines}
              accent={accent}
              section={section}
              onLine={
                recording
                  ? undefined
                  : punchRec
                    ? choosePunchLine
                    : (i) => jump((lines[i]?.start ?? 1) - 1)
              }
              onLineLongPress={recording ? undefined : lineActions}
              parts={parts}
              singing={singing}
              onGetLyrics={track && !recording ? () => void generateLyricsFlow(track) : undefined}
              onWriteLyrics={
                recording
                  ? undefined
                  : () => {
                      // The sync editor plays the song in the player: karaoke closes first.
                      toast('Sing it again once the lyrics are synced', 'create-outline');
                      router.replace(`/lyrics/${trackId}`);
                    }
              }
            />
          </View>
          <View style={{ paddingHorizontal: layout.gutter }}>
            <NotesLane
              melody={asset.melody}
              keyShift={key}
              width={width - layout.gutter * 2}
              accent={accent}
            />
          </View>
          <View style={[styles.controls, { paddingBottom: insets.bottom + space.lg }]}>
            <Pressable
              style={styles.progressHit}
              disabled={!!recording}
              onPress={(e) => seekTo(e.nativeEvent.locationX / (width - layout.gutter * 2))}
              accessibilityLabel="Song position"
            >
              <View style={styles.progressTrack}>
                {section && duration > 0 && !isWholeSong(section, duration) && (
                  <View
                    style={[
                      styles.progressSection,
                      {
                        left: `${(section.start / duration) * 100}%`,
                        width: `${((section.end - section.start) / duration) * 100}%`,
                      },
                    ]}
                  />
                )}
                <View
                  style={[
                    styles.progressFill,
                    { width: `${duration ? (position / duration) * 100 : 0}%` },
                  ]}
                />
              </View>
            </Pressable>
            <View style={styles.times}>
              <Txt variant="caption" tone="white" style={styles.time}>
                {fmtTime(position)}
              </Txt>
              <Txt variant="caption" tone="white" style={styles.time}>
                -{fmtTime(Math.max(0, duration - position))}
              </Txt>
            </View>
            {practice && (
              <View style={styles.loopBar} accessibilityLiveRegion="polite">
                <Ionicons name="repeat" size={16} color="#FFD54A" />
                <Txt variant="caption" tone="white" style={{ flex: 1, letterSpacing: 0 }} numberOfLines={1}>
                  {practiceLabel(practice)}
                </Txt>
                <Pressable
                  style={[styles.loopChip, practice.learn && styles.loopChipOn]}
                  onPress={() => togglePracticeOption('learn')}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: practice.learn }}
                  accessibilityHint="The guide singer starts loud and fades out over three passes"
                >
                  <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                    Learn it
                  </Txt>
                </Pressable>
                <Pressable
                  style={[styles.loopChip, practice.countIn && styles.loopChipOn]}
                  onPress={() => togglePracticeOption('countIn')}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: practice.countIn }}
                >
                  <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                    Count-in
                  </Txt>
                </Pressable>
                <IconButton name="close" label="Stop looping" color="#fff" onPress={stopPractice} />
              </View>
            )}
            <View style={styles.sectionRow}>
              {section && (
                <Pressable
                  style={styles.sectionChip}
                  onPress={sectionMenu}
                  disabled={!!recording}
                  accessibilityRole="button"
                  accessibilityHint="Choose which part of the song to record"
                >
                  <Ionicons name="cut-outline" size={14} color="#fff" />
                  <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                    {punchRec
                      ? punchLine === null
                        ? 'Tap the line to re-sing'
                        : `Re-sings line ${punchLine + 1}`
                      : limitRef.current &&
                    section.start === limitRef.current.start &&
                    section.end === limitRef.current.end
                      ? 'Records over your whole take'
                      : isWholeSong(section, duration)
                        ? 'Records the whole song'
                        : `Records ${fmtTime(section.start)} – ${fmtTime(section.end)}`}
                  </Txt>
                  {!recording && <Ionicons name="chevron-down" size={12} color="#fff" />}
                </Pressable>
              )}
              {!recording && !layer && intro !== null && position < intro - LEAD - 1 && (
                <Pressable
                  style={styles.skipPill}
                  onPress={() => jump(intro - LEAD)}
                  accessibilityRole="button"
                >
                  <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                    Skip intro
                  </Txt>
                  <Ionicons name="play-skip-forward" size={12} color="#fff" />
                </Pressable>
              )}
              {recording && outro !== null && position > outro + 1 && (
                <Pressable
                  style={styles.skipPill}
                  onPress={() => void finishTake()}
                  accessibilityRole="button"
                >
                  <Txt variant="caption" tone="white" style={{ letterSpacing: 0 }}>
                    Finish now
                  </Txt>
                  <Ionicons name="checkmark" size={12} color="#fff" />
                </Pressable>
              )}
            </View>
            <View style={styles.transport}>
              <TransportButton
                icon="refresh"
                label="Start over"
                onPress={restart}
                disabled={!!recording}
              />
              <View style={{ alignItems: 'center', gap: 6 }}>
                <PressableScale
                  style={[styles.rec, recording ? styles.recOn : null]}
                  onPress={() => void record()}
                  accessibilityLabel={recording ? 'Stop recording' : 'Record'}
                >
                  {recording ? (
                    <View style={styles.recStop} />
                  ) : (
                    <Ionicons name="mic" size={30} color="#fff" />
                  )}
                </PressableScale>
                <Txt variant="caption" tone="white" style={styles.btnLabel}>
                  {recording ? 'Stop' : 'Record'}
                </Txt>
              </View>
              <TransportButton
                icon={playing ? 'pause' : 'play'}
                label={playing ? 'Pause' : 'Practice'}
                onPress={togglePlay}
                disabled={!!recording}
              />
            </View>
            <View style={styles.tools}>
              {layer || punchRec ? (
                <View
                  style={styles.keyBox}
                  accessibilityLabel="The key is set by the take you're singing over"
                >
                  <Ionicons
                    name={punchRec ? 'mic' : 'layers'}
                    size={16}
                    color="#fff"
                    style={{ marginLeft: space.md }}
                  />
                  <Txt variant="callout" tone="white" style={{ paddingHorizontal: space.md }}>
                    {key ? `Key ${key > 0 ? `+${key}` : key}` : punchRec ? 'Your take' : 'Layer'}
                  </Txt>
                </View>
              ) : (
              <View style={styles.keyBox}>
                <IconButton
                  name="remove"
                  label="Lower key"
                  color="#fff"
                  onPress={() => changeKey(-1)}
                />
                <Txt variant="callout" tone="white" style={{ minWidth: 64, textAlign: 'center' }}>
                  Key {key > 0 ? `+${key}` : key}
                </Txt>
                <IconButton
                  name="add"
                  label="Raise key"
                  color="#fff"
                  onPress={() => changeKey(1)}
                />
              </View>
              )}
              <Pressable
                style={styles.toolBtn}
                onPress={() => setMixOpen(true)}
                accessibilityRole="button"
              >
                <Ionicons name="options" size={18} color="#fff" />
                <Txt variant="callout" tone="white">
                  Mix
                </Txt>
              </Pressable>
              {lines.length > 0 && (
                <Pressable
                  style={styles.toolBtn}
                  onPress={() => setLinesOpen(true)}
                  accessibilityRole="button"
                >
                  <Ionicons name="list" size={18} color="#fff" />
                  <Txt variant="callout" tone="white">
                    Lines
                  </Txt>
                </Pressable>
              )}
              {route && (
                <Ionicons
                  name={
                    route.headphones ? 'headset' : route.bluetooth ? 'bluetooth' : 'volume-high'
                  }
                  size={18}
                  color="rgba(255,255,255,0.7)"
                  accessibilityLabel={
                    route.headphones ? 'Headphones' : route.bluetooth ? 'Bluetooth' : 'Speaker'
                  }
                />
              )}
            </View>
          </View>
          <PartsSheet
            visible={partsOpen}
            onClose={() => setPartsOpen(false)}
            lines={lines}
            parts={parts}
            onParts={changeParts}
            singing={singing}
            onSinging={(s) => changeSinging(s)}
            locked={!!recording}
          />
          <MixSheet
            visible={mixOpen}
            onClose={() => setMixOpen(false)}
            mix={mix}
            onChange={updateMix}
            monitor={prefs?.monitor ?? true}
            onMonitor={(on) => {
              setPrefs((p) => (p ? { ...p, monitor: on } : p));
              MusicaStudio?.setMonitor(on);
            }}
            headphones={!!route?.headphones}
            bluetooth={!!route?.bluetooth}
            layered={layer ? { guideBaked: layer.guideBaked } : null}
          />
          {section && (
            <LinesSheet
              visible={linesOpen}
              onClose={() => setLinesOpen(false)}
              lines={limitRef.current ? linesWithin(lines, limitRef.current) : lines}
              section={section}
              duration={duration}
              canJump={!recording}
              onJump={jump}
              onSection={setSection}
              onDuet={punchRec ? undefined : () => setPartsOpen(true)}
              onLoop={(l) => {
                const i = lines.indexOf(l);
                if (i >= 0)
                  startPractice(
                    newPractice([[i, i]], practiceRef.current?.learn, practiceRef.current?.countIn),
                  );
              }}
            />
          )}
        </>
      )}

      {recording && (
        <View style={[styles.recPill, { top: insets.top + 64 }]} pointerEvents="none">
          <View style={styles.recPillDot} />
          <Txt variant="caption" tone="white" style={{ letterSpacing: 0.5 }}>
            REC {fmtTime(position)}
          </Txt>
        </View>
      )}

      {countIn > 0 && (
        <View style={styles.countIn} pointerEvents="none">
          <Txt variant="display" tone="white" style={{ fontSize: 96, lineHeight: 110 }}>
            {countIn}
          </Txt>
        </View>
      )}

      <Modal
        visible={!!pending}
        transparent
        animationType="fade"
        onRequestClose={() => discard(false)}
      >
        <View style={styles.summaryWrap}>
          <ScrollView
            style={{ flexGrow: 0, borderRadius: radius.xl, backgroundColor: colors.elevated }}
            contentContainerStyle={styles.summary}
          >
            {punchRec ? (
              <>
                <Ionicons name="mic" size={44} color={colors.accent} />
                <Txt variant="title" style={{ textAlign: 'center' }}>
                  Line {(punchLine ?? 0) + 1} re-sung
                </Txt>
                <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                  Use it to put it in your take in place of the old line, with a short crossfade
                  either side. You can undo it on the recording.
                </Txt>
              </>
            ) : pending?.score == null ? (
              <>
                <Ionicons name="layers" size={44} color={colors.accent} />
                <Txt variant="title" style={{ textAlign: 'center' }}>
                  {layer ? `Voice ${layer.base.layers + 1} recorded` : 'Take recorded'}
                </Txt>
                <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                  Keep it to hear the voices together, re-mix it or share it.
                </Txt>
              </>
            ) : (
              <>
                <Txt variant="caption" tone="secondary" style={{ letterSpacing: 1 }}>
                  YOUR SCORE
                </Txt>
                <Txt variant="display" style={{ fontSize: 64, lineHeight: 72 }}>
                  {pending.score}
                </Txt>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  {Array.from({ length: 5 }, (_, i) => (
                    <Ionicons
                      key={i}
                      name={i < stars(pending.score ?? 0) ? 'star' : 'star-outline'}
                      size={26}
                      color="#FFB800"
                    />
                  ))}
                </View>
                <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                  {pending.score >= 75 ? 'Brilliant! ' : pending.score >= 45 ? 'Nice one. ' : ''}
                  Keep it to listen any time, re-mix it or share it.
                </Txt>
                {pending.report && (
                  <TakeReportView
                    report={pending.report}
                    lines={lines}
                    score={pending.score}
                    previousBest={best}
                    onPractice={saving ? undefined : (ls) => void keep(ls)}
                    practiceTitle="Save & practice these"
                  />
                )}
              </>
            )}
            {summaryError && (
              <Txt variant="subhead" tone="danger" style={{ textAlign: 'center' }}>
                {summaryError}
              </Txt>
            )}
            <Button
              title={punchRec ? 'Use this line' : 'Save recording'}
              icon={punchRec ? 'checkmark' : 'download-outline'}
              loading={saving}
              onPress={() => void (punchRec ? applyPunch() : keep())}
              style={{ alignSelf: 'stretch' }}
            />
            <Button
              title="Sing again"
              icon="refresh"
              kind="secondary"
              disabled={saving}
              onPress={() => discard(true)}
              style={{ alignSelf: 'stretch' }}
            />
            <Button title="Discard" kind="ghost" disabled={saving} onPress={() => discard(false)} />
          </ScrollView>
        </View>
      </Modal>
      {/* A full-screen modal on iOS: menus and toasts must be presented from here to be seen. */}
      <SheetHost />
      <ToastHost bottomOffset={insets.bottom + 300} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0F' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    gap: space.sm,
  },
  scoreBadge: {
    minWidth: 56,
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
    paddingHorizontal: space.xxl,
  },
  bar: {
    alignSelf: 'stretch',
    height: 6,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.2)',
    overflow: 'hidden',
  },
  barFill: { height: 6, borderRadius: 3, backgroundColor: '#fff' },
  lyrics: { flex: 1 },
  controls: { paddingHorizontal: layout.gutter, paddingTop: space.lg, gap: space.sm },
  progressHit: { height: 24, justifyContent: 'center' },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.25)',
    overflow: 'hidden',
  },
  progressFill: { height: 4, backgroundColor: '#fff' },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -6 },
  time: { opacity: 0.7, letterSpacing: 0 },
  transport: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-evenly' },
  side: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sideWrap: { alignItems: 'center', gap: 6, paddingTop: 12, width: 84 },
  btnLabel: { opacity: 0.8, letterSpacing: 0 },
  rec: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  recOn: { backgroundColor: '#fff' },
  recStop: { width: 26, height: 26, borderRadius: 6, backgroundColor: '#FF3B30' },
  recPill: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,59,48,0.9)',
  },
  recPillDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' },
  progressSection: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(255,255,255,0.28)',
  },
  sectionRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.xs,
    minHeight: 30,
  },
  sectionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  skipPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,213,74,0.35)',
  },
  tools: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.sm,
  },
  keyBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.lg,
    height: 40,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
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
  summaryWrap: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    padding: space.xl,
  },
  summary: { padding: space.xl, gap: space.md, alignItems: 'center' },
  loopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingLeft: space.md,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,213,74,0.16)',
  },
  loopChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  loopChipOn: { backgroundColor: 'rgba(255,213,74,0.45)', borderColor: 'transparent' },
});

/** "Looping line 4 · pass 2", or with several loops "Line 4 (2 of 3) · pass 1 of 3". */
function practiceLabel(p: Practice): string {
  const r = p.ranges[p.at];
  if (!r) return 'Looping';
  if (p.ranges.length === 1) return `Looping ${rangeLabel(r).toLowerCase()} · pass ${p.pass + 1}`;
  return `${rangeLabel(r)} (${p.at + 1} of ${p.ranges.length}) · pass ${p.pass + 1} of ${PASSES_PER_LOOP}`;
}

/** A labelled round button beside Record (Start over, Practice). */
function TransportButton({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: 'refresh' | 'play' | 'pause';
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <View style={[styles.sideWrap, disabled && { opacity: 0.35 }]}>
      <PressableScale
        style={styles.side}
        onPress={onPress}
        disabled={disabled}
        accessibilityLabel={label}
      >
        <Ionicons
          name={icon}
          size={24}
          color="#fff"
          style={icon === 'play' ? { marginLeft: 3 } : null}
        />
      </PressableScale>
      <Txt variant="caption" tone="white" style={styles.btnLabel}>
        {label}
      </Txt>
    </View>
  );
}

/** Playing out of the phone's own speaker, which the mic hears (Bluetooth and wired don't leak). */
function onSpeaker(route: StudioRoute | null): boolean {
  return !!route && !route.headphones && !route.bluetooth;
}
