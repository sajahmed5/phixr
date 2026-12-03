import { AppState } from 'react-native';

const mockRpc = jest.fn();
jest.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => mockRpc(...a) } }));

type Change = (s: string) => void;
let onAppState: Change | undefined;
jest.spyOn(AppState, 'addEventListener').mockImplementation(((_t: string, fn: Change) => {
  onAppState = fn;
  return { remove: () => {} };
}) as unknown as typeof AppState.addEventListener);

// Loaded after the mocks, so it sees them.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { recheckTick } = require('../ticks') as typeof import('../ticks');

const flush = async () => {
  jest.advanceTimersByTime(100);
  await Promise.resolve();
  await Promise.resolve();
};

describe('ticks', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockRpc.mockReset();
    mockRpc.mockResolvedValue({ data: { saj: 'person' }, error: null });
  });
  afterEach(() => jest.useRealTimers());

  it('asks the server again on a recheck, even straight after an answer', async () => {
    recheckTick('saj');
    await flush();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    recheckTick('saj');
    await flush();
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenLastCalledWith('account_ticks', { _handles: ['saj'] });
  });

  it('listens for the app coming back to the front', () => {
    expect(typeof onAppState).toBe('function');
    // Nothing on screen: coming back asks for nothing.
    onAppState?.('active');
    jest.advanceTimersByTime(100);
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
