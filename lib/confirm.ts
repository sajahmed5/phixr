import { Alert, Platform } from 'react-native';

/** Cross-platform "something went wrong" message. `Alert.alert` is a no-op on web. */
export function notify(title: string, message?: string): void {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.alert(message ? `${title}\n\n${message}` : title);
    return;
  }
  Alert.alert(title, message);
}

/** Cross-platform yes/no confirm. Resolves true if the user confirms. */
export function confirm(
  title: string,
  message?: string,
  confirmLabel = 'OK',
  // Red confirm button by default (most confirms here guard a delete/block/leave).
  // Pass false for harmless confirms such as "Download".
  destructive = true,
  cancelLabel = 'Cancel',
): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(typeof window !== 'undefined' && window.confirm(message ?? title));
  }
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
      { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
    ]);
  });
}
