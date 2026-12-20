import { toast, useToast } from '../store/toast';
import { confirm } from '../ui/sheets';
import {
  downloadStudioModel,
  setStudioMode,
  STUDIO_MODEL,
  studioAvailable,
  studioModelInstalled,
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

async function downloadAndEnable(): Promise<void> {
  if (downloading) return;
  downloading = true;
  const id = useToast.getState().show({
    message: `Downloading the singing model (${STUDIO_MODEL.mb} MB)…`,
    icon: 'cloud-download',
    progress: 0,
    sticky: true,
  });
  try {
    await downloadStudioModel((f) => useToast.getState().update(id, { progress: f }));
    useToast.getState().hide(id);
    await setStudioMode(true);
    toast('Studio is on · tap Sing on any song', 'mic');
  } catch {
    useToast.getState().hide(id);
    toast('Download failed · check your connection', 'cloud-offline');
  } finally {
    downloading = false;
  }
}
