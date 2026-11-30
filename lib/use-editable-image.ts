import { useImage, type SkImage } from '@shopify/react-native-skia';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useCallback, useState } from 'react';

/** Plenty for the editor, which exports at the size of the screen. */
const MAX_EDGE = 4096;

/**
 * A photo the editor can draw. iPhone camera photos come from the library as HEIC, which
 * Skia can't read, so anything it refuses is made into a JPEG by the phone and tried again.
 */
export function useEditableImage(uri: string | null): { image: SkImage | null; failed: boolean } {
  // Kept with the photo it belongs to, so another photo starts afresh.
  const [made, setMade] = useState<{ from: string; uri: string | null } | null>(null);
  const mine = made && made.from === uri ? made : null;

  const onError = useCallback(() => {
    if (!uri) return;
    if (mine) {
      setMade({ from: uri, uri: null }); // the JPEG didn't open either
      return;
    }
    void toJpeg(uri)
      .then((jpeg) => setMade({ from: uri, uri: jpeg }))
      .catch(() => setMade({ from: uri, uri: null }));
  }, [uri, mine]);

  const image = useImage(mine ? mine.uri : uri, onError);
  return { image, failed: !!uri && mine !== null && mine.uri === null };
}

async function toJpeg(uri: string): Promise<string> {
  const whole = await ImageManipulator.manipulate(uri).renderAsync();
  let picture = whole;
  if (Math.max(whole.width, whole.height) > MAX_EDGE) {
    picture = await ImageManipulator.manipulate(whole)
      .resize(whole.width >= whole.height ? { width: MAX_EDGE } : { height: MAX_EDGE })
      .renderAsync();
  }
  return (await picture.saveAsync({ compress: 0.95, format: SaveFormat.JPEG })).uri;
}
