import { Alert, Platform } from 'react-native';

import { confirm } from '@/lib/confirm';
import { supabase } from '@/lib/supabase';

/** 'local' = this device only; 'global' = everywhere this account is signed in. */
export type SignOutScope = 'local' | 'global';

/** Other live sign-ins of this account. 0 when offline — all-devices needs the server anyway. */
async function otherSessionCount(): Promise<number> {
  const { data, error } = await supabase.rpc('my_other_session_count');
  return error ? 0 : Number(data ?? 0);
}

/**
 * The Sign out question. Signed in elsewhere too → this device or all devices; otherwise a
 * plain confirm. Resolves null when cancelled.
 */
export async function askSignOutScope(handle?: string | null): Promise<SignOutScope | null> {
  const who = handle ? ` of @${handle}` : '';
  const others = await otherSessionCount().catch(() => 0);
  if (others < 1 || Platform.OS === 'web') {
    return (await confirm(`Sign out${who}?`, undefined, 'Sign out')) ? 'local' : null;
  }
  return new Promise((resolve) => {
    Alert.alert(
      `Sign out${who}?`,
      `This account looks signed in on ${others} other device${others === 1 ? '' : 's'} too.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: 'This device only', onPress: () => resolve('local') },
        { text: 'All devices', style: 'destructive', onPress: () => resolve('global') },
      ],
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}

/**
 * End a session on the server without touching the one this client holds. 'local': true
 * when it's ended or already was. 'global': true only when the server confirmed it.
 */
export async function revokeSession(accessToken: string, scope: SignOutScope): Promise<boolean> {
  try {
    const { error } = await supabase.auth.admin.signOut(accessToken, scope);
    if (!error) return true;
    // Already gone is fine for one session; for every device only a real yes counts.
    return scope === 'local' && [401, 403, 404].includes(error.status ?? 0);
  } catch {
    return false;
  }
}
