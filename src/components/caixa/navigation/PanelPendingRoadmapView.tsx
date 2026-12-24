import {
  getPanelFeatureMeta,
  isFeatureLockedForCapabilities,
} from '../../../config/panelFeatureStatus';
import type { SubscriptionEntitlements } from '../../../config/subscriptionPlans';
import { PendingFeaturePlaceholder } from '../../shared/PendingFeaturePlaceholder';

/** The construction registry remains available in source, not as a merchant-facing roadmap. */
export function PanelPendingRoadmapView({ entitlements }: { section: 'pix_online'; entitlements?: SubscriptionEntitlements }) {
  const feature = getPanelFeatureMeta('pix_online');
  if (!feature) return null;
  return <PendingFeaturePlaceholder
    feature={feature}
    locked={isFeatureLockedForCapabilities('pix_online', entitlements as Readonly<Record<string, boolean | undefined>> | undefined)}
  />;
}
