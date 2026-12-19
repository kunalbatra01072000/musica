import * as ImagePicker from 'expo-image-picker';

import type { Palette } from '../lib/color';
import { storeArtwork } from '../lib/device';
import { toast } from '../store/toast';

/** Lets the user pick and square-crop a photo, stored under documents/artwork. Null if cancelled. */
export async function pickArtworkImage(): Promise<{
  path: string;
  palette: Palette | null;
} | null> {
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
  });
  if (res.canceled || !res.assets[0]) return null;
  try {
    return await storeArtwork({ uri: res.assets[0].uri });
  } catch {
    toast("Couldn't use that image", 'alert-circle');
    return null;
  }
}
