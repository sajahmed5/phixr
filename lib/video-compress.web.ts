/**
 * Web build: there is no native compressor, so the original file is uploaded as-is
 * (the server's size check still applies). See video-compress.ts.
 */
export async function compressVideo(uri: string): Promise<string> {
  return uri;
}
