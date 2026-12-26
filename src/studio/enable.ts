import { toast, useToast } from '../store/toast';
import { confirm } from '../ui/sheets';
import { fmtDownloaded } from './eta';
import {
  downloadStudioModel,
  setStudioMode,
  STUDIO_MODEL,
  studioAvailable,
  studioModelInstalled,
  useStudioDownload,
} from './model';

let downloading = false;

/** Turns Studio mode on, offering the one-time model download first. */
export function enableStudio(): void {
  if (!studioAvailable()) {
    toast('Install the latest musica build to use Studio', 'information-circle');
    return;
  }
  if (studioModelInstalled()) {
    void setStudioMode(true);
    toast('Studio is on · tap Sing on any song', 'mic');
    return;
  }
  confirm({
    title: 'Turn on Studio?',
    message: `Karaoke needs a one-time download of the singing model (${STUDIO_MODEL.mb} MB). Songs are prepared on this phone; nothing is uploaded.`,
    confirm: `Download · ${STUDIO_MODEL.mb} MB`,
    onConfirm: () => void downloadAndEnable(),
  });
}

let abort: AbortController | null = null;

/** Stops downloading the singing model (Studio stays off). */
export function cancelStudioDownload(): void {
  abort?.abort();
}

const downloadMessage = (f: number) =>
  `Downloading the singing model · ${fmtDownloaded(f, STUDIO_MODEL.mb)} (${Math.round(f * 100)}%)`;

async function downloadAndEnable(): Promise<void> {
  if (downloading) return;
  downloading = true;
  const ctrl = new AbortController();
  abort = ctrl;
  useStudioDownload.setState({ progress: 0 });
  const id = useToast.getState().show({
    message: downloadMessage(0),
    icon: 'cloud-download',
    progress: 0,
    sticky: true,
    action: { label: 'Cancel', onPress: cancelStudioDownload },
  });
  // Whole percents only: progress events arrive many times a second.
  let shown = -1;
  try {
    await downloadStudioModel((f) => {
      const pct = Math.floor(f * 100);
      if (pct === shown) return;
      shown = pct;
      useStudioDownload.setState({ progress: f });
      useToast.getState().update(id, { progress: f, message: downloadMessage(f) });
    }, ctrl.signal);
    useToast.getState().hide(id);
    await setStudioMode(true);
    toast('Studio is on · tap Sing on any song', 'mic');
  } catch {
    useToast.getState().hide(id);
    if (ctrl.signal.aborted) toast('Download cancelled', 'close-circle');
    else toast('Download failed · check your connection', 'cloud-offline');
  } finally {
    downloading = false;
    abort = null;
    useStudioDownload.setState({ progress: null });
  }
}
