import { Platform } from 'react-native';

import { supabase } from '@/lib/supabase';

/**
 * GIF search for the editor's GIF tab (video posts). Goes through the `giphy` edge
 * function, which holds the GIPHY key, applies the rating (PG, or G for under-18s) and
 * caches. Empty query → trending.
 */
export type Gif = { id: string; title: string; url: string; width: number; height: number };

export class GifSearchError extends Error {
  constructor(
    message: string,
    /** 'not_configured' (no key yet), 'busy' (rate limit), or 'failed'. */
    readonly reason: 'not_configured' | 'busy' | 'failed',
  ) {
    super(message);
  }
}

export async function searchGifs(q: string, offset = 0): Promise<Gif[]> {
  const { data, error } = await supabase.functions.invoke('giphy', {
    body: { q, offset, platform: Platform.OS },
  });
  if (error) {
    // FunctionsHttpError carries the response; read our { error } code from it.
    let code = '';
    try {
      const ctx = (error as { context?: Response }).context;
      code = ctx ? String(((await ctx.json()) as { error?: string }).error ?? '') : '';
    } catch {
      // not JSON
    }
    if (code === 'giphy_not_configured') throw new GifSearchError('GIFs aren’t switched on yet.', 'not_configured');
    if (code === 'rate_limited' || code === 'giphy_busy') {
      throw new GifSearchError('Too many GIF searches — try again in a bit.', 'busy');
    }
    throw new GifSearchError('Couldn’t load GIFs.', 'failed');
  }
  return ((data as { gifs?: Gif[] } | null)?.gifs ?? []).filter((g) => g.url && g.width && g.height);
}
