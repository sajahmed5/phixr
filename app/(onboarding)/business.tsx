import { useRouter } from 'expo-router';

import { ApplicationFlow } from '@/components/business/application-flow';

/** Sign-up, business accounts only: the application, which can be left for later. */
export default function OnboardingBusinessScreen() {
  const router = useRouter();
  return (
    <ApplicationFlow
      atSignup
      onBack={() => (router.canGoBack() ? router.back() : router.replace('/(onboarding)/use'))}
      onExit={() => router.push('/(onboarding)/tags')}
      exitLabel="Do this later"
    />
  );
}
