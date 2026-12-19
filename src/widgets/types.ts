/** Props pushed to the Now Playing home-screen widget. */
export interface NowPlayingProps {
  title: string;
  artist: string;
  /** file:// URI readable by the widget (Android: app storage; iOS: the shared widgets directory). */
  artwork: string | null;
  playing: boolean;
  hasTrack: boolean;
}
