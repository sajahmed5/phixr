import { Platform } from 'react-native';

/**
 * Pre-launch switch for the web version of Phixr (joinphixr.com).
 *
 * While this is false, nobody can log in, sign up or use the app in a browser: every web
 * page except the public ones below shows the "coming soon" screen, which points to the
 * waitlist on joinphixr.com. The iPhone and Android apps are not affected.
 *
 * Still open on the web: the legal documents and account-deletion page (the app stores
 * link to them), the parent-approval page (a parent answering by email), and the two email-link pages (confirm email, reset password) so a tester
 * who opens one of those emails on a computer can still finish.
 *
 * Also closed while false: "Connect to Phixr" (/oauth/authorize) for outside apps, because
 * it needs a web sign-in.
 *
 * Flip to true at launch.
 */
export const WEB_APP_OPEN = false;

export const webAppClosed = Platform.OS === 'web' && !WEB_APP_OPEN;

/** Pages readable on the web while the web app is closed (first route segment[s]). */
export function isOpenOnWebWhileClosed(parts: string[]): boolean {
  return (
    (parts[0] === 'legal' && parts[1] !== 'accept') ||
    parts[0] === 'account-deletion' ||
    parts[0] === 'parent' ||
    parts[0] === 'reset-password' ||
    (parts[0] === 'auth' && parts[1] === 'confirm') ||
    parts[0] === 'coming-soon'
  );
}
