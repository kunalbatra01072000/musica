import { type NativeModule, requireOptionalNativeModule } from 'expo';

export type AutoCommand =
  | { type: 'play' | 'pause' | 'next' | 'previous' }
  | { type: 'seek'; position: number }
  | { type: 'jump'; index: number }
  | { type: 'repeat'; mode: 'off' | 'all' | 'one' }
  | { type: 'shuffle'; enabled: boolean }
  | { type: 'playId'; id: string }
  | { type: 'playSearch'; query: string };

export interface AutoRequest {
  requestId: string;
  kind: 'children' | 'item' | 'search';
  id?: string;
  query?: string;
  /** Media3 browse page for 'children' (0-based); absent when the whole list is wanted. */
  page?: number;
  pageSize?: number;
}

type Events = {
  onCommand(cmd: AutoCommand): void;
  onRequest(req: AutoRequest): void;
};

declare class MusicaAutoModule extends NativeModule<Events> {
  setState(json: string): void;
  respond(requestId: string, json: string): void;
  notifyLibraryChanged(): void;
}

/** Android Auto bridge (modules/musica-auto). Null on iOS and in Jest. */
export const MusicaAuto = requireOptionalNativeModule<MusicaAutoModule>('MusicaAuto');
