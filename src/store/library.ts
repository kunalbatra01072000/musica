import { create } from 'zustand';

/** Bumped after any library mutation; screens re-query when it changes. */
export const useLibraryVersion = create<{ version: number }>(() => ({ version: 0 }));

export const bumpLibrary = () => useLibraryVersion.setState((s) => ({ version: s.version + 1 }));
