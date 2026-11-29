import { Video } from 'react-native-compressor';

/**
 * Native video compression (iOS / Android). Kept in its own module so the web build
 * never imports react-native-compressor: that package (via react-native-nitro-modules)
 * touches React Native's native bridge as soon as it loads, which crashed the whole
 * joinphixr.com web bundle at startup. Web gets video-compress.web.ts instead.
 */
export async function compressVideo(
  uri: string,
  options: { maxSize: number; bitrate: number },
  onProgress?: (fraction: number) => void,
): Promise<string> {
  return Video.compress(
    uri,
    { compressionMethod: 'manual', maxSize: options.maxSize, bitrate: options.bitrate, preserveMetadata: false },
    (p) => onProgress?.(p),
  );
}
