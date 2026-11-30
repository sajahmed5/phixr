import { Stack, useRouter } from 'expo-router';

import { ApplicationFlow } from '@/components/business/application-flow';
import { BusinessOnly } from '@/components/business-only';
import { useIsBusiness } from '@/lib/account-type';

/** The business application, from Settings, Business tools or a notification. */
export default function BusinessApplyScreen() {
  const router = useRouter();
  const isBusiness = useIsBusiness();
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/settings/business'));
  return (
    <>
      {/* The flow has its own back button; a personal account needs the header's. */}
      <Stack.Screen options={{ headerShown: !isBusiness, title: 'Your business' }} />
      <BusinessOnly feature="Business approvals">
        <ApplicationFlow onExit={leave} exitLabel="Not now" />
      </BusinessOnly>
    </>
  );
}
