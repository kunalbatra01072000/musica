import { handleIncomingFiles } from '@/import/sources';

/**
 * Intercepts system links before routing:
 * - iOS "Open in musica" delivers a file:// URL (copied into Documents/Inbox)
 * - Android "Open with" delivers a content:// or file:// URI
 * - expo-sharing (Android share sheet) uses the `expo-sharing` host; payloads are read in the root layout.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (path.startsWith('file://') || path.startsWith('content://')) {
      handleIncomingFiles([{ uri: path }]);
      return '/';
    }
    const url = new URL(path, 'musica://app');
    if (url.hostname === 'expo-sharing') return '/';
    return path;
  } catch {
    return '/';
  }
}
