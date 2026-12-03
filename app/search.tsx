import { Redirect } from 'expo-router';

/** Search is the Discover tab now (3 December). Old links to /search land there. */
export default function SearchRedirect() {
  return <Redirect href="/discover" />;
}
