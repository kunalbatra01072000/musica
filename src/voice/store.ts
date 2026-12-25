import { create } from 'zustand';

import type { IconName } from '../ui/primitives';

/** What a voice command did, shown on the result card. */
export interface VoiceResult {
  title: string;
  subtitle?: string | null;
  icon: IconName;
  artwork?: string | null;
  /** Puts the queue back the way it was. */
  undo?: () => void;
  /** A follow-up button ("Open"). */
  action?: { label: string; run: () => void };
}

/** A question before a long-running, privacy or destructive command. */
export interface VoiceConfirm {
  title: string;
  message?: string;
  label: string;
  icon: IconName;
  destructive?: boolean;
}

export interface VoiceOption {
  title: string;
  subtitle?: string | null;
  icon: IconName;
  run: () => Promise<void>;
}

/**
 * idle → (typing or) listening → thinking → result / choose / error. `offer` asks before downloading the
 * speech model (phones without on-device recognition).
 */
export type VoicePhase =
  | 'idle'
  | 'typing'
  | 'listening'
  | 'thinking'
  | 'result'
  | 'choose'
  | 'confirm'
  | 'error'
  | 'offer'
  | 'downloading';

export interface VoiceState {
  phase: VoicePhase;
  /** What was heard so far (live while listening). */
  transcript: string;
  /** Microphone level 0–1 for the listening animation. */
  level: number;
  result: VoiceResult | null;
  prompt: string | null;
  options: VoiceOption[];
  confirm: VoiceConfirm | null;
  error: string | null;
  /** Download progress 0–1 while the speech model downloads. */
  progress: number;
}

export const IDLE: VoiceState = {
  phase: 'idle',
  transcript: '',
  level: 0,
  result: null,
  prompt: null,
  options: [],
  confirm: null,
  error: null,
  progress: 0,
};

export const useVoice = create<VoiceState>(() => IDLE);
