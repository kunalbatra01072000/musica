import { requireOptionalNativeModule } from 'expo';
import type { ExpoSpeechRecognitionModuleType } from 'expo-speech-recognition/build/ExpoSpeechRecognitionModule.types';
import { Platform } from 'react-native';

/**
 * expo-speech-recognition (the phone's own speech recognizer). Null in Jest and in builds made
 * before the voice assistant, which then fall back to Whisper or typing.
 */
export const Speech = requireOptionalNativeModule<ExpoSpeechRecognitionModuleType>('ExpoSpeechRecognition');

/**
 * True when the phone can turn speech into text without the internet. Android before 13 can't
 * be told to stay offline (the library would use Google's online recognizer), so it doesn't count.
 */
export function offlineRecognizer(): boolean {
  const s = Speech;
  if (!s) return false;
  if (Platform.OS === 'android' && Number(Platform.Version) < 33) return false;
  try {
    return s.isRecognitionAvailable() && s.supportsOnDeviceRecognition();
  } catch {
    return false;
  }
}
