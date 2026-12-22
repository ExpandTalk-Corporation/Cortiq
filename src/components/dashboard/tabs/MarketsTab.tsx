// Settings → Markets & legal rules: the jurisdiction engine's view for the site (spec 2026-12-04).
import { RulesByMarketTab } from '@/components/dashboard/jurisdiction/RulesByMarketTab';
import { ComplianceCenter } from '@/components/dashboard/jurisdiction/ComplianceCenter';
import WaitlistManager from '@/components/dashboard/WaitlistManager';
import { CoverageByCountryCard } from '@/components/dashboard/jurisdiction/CoverageByCountryCard';
import type { Site } from '@/types/dashboard';

export function MarketsTab({ selectedSite }: { selectedSite: Site }) {
  return (
    <div className="space-y-6">
      <RulesByMarketTab selectedSite={selectedSite} />
      <CoverageByCountryCard selectedSite={selectedSite} />
      <ComplianceCenter />
      {/* Platform admins only, like the Compliance Center; renders nothing for customers. */}
      <WaitlistManager />
    </div>
  );
}
