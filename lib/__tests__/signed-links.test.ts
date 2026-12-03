// Reports 137–140: links signed once are reused, so a screen you come back to doesn't
// wait on the server again before its pictures can show.

const mockRpc = jest.fn();
const mockCreateSignedUrls = jest.fn();
jest.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (...a: unknown[]) => mockRpc(...a),
    storage: { from: () => ({ createSignedUrls: (...a: unknown[]) => mockCreateSignedUrls(...a) }) },
  },
}));
jest.mock('@/lib/settings', () => ({
  getClientSettings: async () => ({ media_cdn_enabled: 1 }),
  settingNumber: (s: Record<string, number>, k: string, f: number) => s[k] ?? f,
}));
jest.mock('expo-image', () => ({ Image: {} }));
jest.mock('@/lib/video-trim', () => ({ LONG_VIDEO_SECONDS: 60 }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const media = require('../media') as typeof import('../media');

const inHours = (h: number) => Math.floor(Date.now() / 1000 + h * 3600);
const r2 = (key: string, hours = 24) => `https://media.phixrcdn.com/m/${key}?e=${inHours(hours)}&s=sig`;

describe('signed picture links', () => {
  beforeEach(() => {
    media.clearSignedLinks();
    mockRpc.mockReset();
    mockCreateSignedUrls.mockReset();
  });

  it('asks the server once, then reuses the link', async () => {
    mockRpc.mockResolvedValue({ data: [{ key: 'a/1.webp', url: r2('a/1.webp') }], error: null });
    const first = await media.signMediaPaths(['a/1.webp']);
    const second = await media.signMediaPaths(['a/1.webp']);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(second.get('a/1.webp')).toBe(first.get('a/1.webp'));
  });

  it('only asks for the keys it has not seen', async () => {
    mockRpc.mockResolvedValueOnce({ data: [{ key: 'a/1.webp', url: r2('a/1.webp') }], error: null });
    await media.signMediaPaths(['a/1.webp']);
    mockRpc.mockResolvedValueOnce({ data: [{ key: 'b/2.webp', url: r2('b/2.webp') }], error: null });
    const out = await media.signMediaPaths(['a/1.webp', 'b/2.webp']);
    expect(mockRpc).toHaveBeenLastCalledWith('sign_media', { _keys: ['b/2.webp'] });
    expect([...out.keys()].sort()).toEqual(['a/1.webp', 'b/2.webp']);
  });

  it('signs again when a link is about to run out', async () => {
    mockRpc.mockResolvedValue({ data: [{ key: 'a/1.webp', url: r2('a/1.webp', 0.1) }], error: null });
    await media.signMediaPaths(['a/1.webp']);
    await media.signMediaPaths(['a/1.webp']);
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });

  it('forgets every link on sign-out or an account switch', async () => {
    mockRpc.mockResolvedValue({ data: [{ key: 'a/1.webp', url: r2('a/1.webp') }], error: null });
    await media.signMediaPaths(['a/1.webp']);
    media.clearSignedLinks();
    await media.signMediaPaths(['a/1.webp']);
    expect(mockRpc).toHaveBeenCalledTimes(2);
  });

  it('reads when a link expires', () => {
    const now = Date.now();
    expect(media.linkExpiry(`https://media.phixrcdn.com/m/k?e=2000000000&s=x`, now)).toBe(2000000000 * 1000);
    // Supabase links: the two hours they're signed for.
    expect(media.linkExpiry('https://x.supabase.co/storage/v1/object/sign/media/k?token=t', now)).toBe(
      now + 2 * 3600 * 1000,
    );
  });
});
