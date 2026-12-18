import { create } from 'zustand';

export interface Toast {
  id: number;
  message: string;
  icon?: string;
  action?: { label: string; onPress: () => void };
  /** Progress 0..1 shows a progress bar and keeps the toast until done. */
  progress?: number;
  sticky?: boolean;
}

interface ToastState {
  toast: Toast | null;
  show(t: Omit<Toast, 'id'>, durationMs?: number): number;
  update(id: number, patch: Partial<Toast>): void;
  hide(id?: number): void;
}

let seq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export const useToast = create<ToastState>((set, get) => ({
  toast: null,
  show(t, durationMs = 2600) {
    const id = ++seq;
    if (timer) clearTimeout(timer);
    set({ toast: { ...t, id } });
    if (!t.sticky) timer = setTimeout(() => get().hide(id), durationMs);
    return id;
  },
  update(id, patch) {
    const cur = get().toast;
    if (cur?.id === id) set({ toast: { ...cur, ...patch } });
  },
  hide(id) {
    if (id === undefined || get().toast?.id === id) set({ toast: null });
  },
}));

export const toast = (message: string, icon?: string, action?: Toast['action']) =>
  useToast.getState().show({ message, icon, action }, action ? 4500 : 2600);
