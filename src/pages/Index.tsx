import { useSEO } from "@/hooks/useSEO";
import { seoFor } from "@/marketing-routes";
import PublicNavigation from "@/components/PublicNavigation";
import PublicFooter from "@/components/PublicFooter";
import { HeroSection } from "@/components/home/HeroSection";
import { AiTrafficSection } from "@/components/home/AiTrafficSection";
import { RulesMarketsSection } from "@/components/home/RulesMarketsSection";
import { ToolsSection } from "@/components/home/ToolsSection";
import { ConsentSection } from "@/components/home/ConsentSection";
import { AttributionSection } from "@/components/home/AttributionSection";
import { OperationsSection } from "@/components/home/OperationsSection";
import { ClosingCta } from "@/components/home/ClosingCta";

const Index = () => {
  useSEO(seoFor("/"));

  return (
    <div className="min-h-screen bg-background">
      <PublicNavigation />
      <HeroSection />
      <AiTrafficSection />
      <AttributionSection />
      <ToolsSection />
      <ConsentSection />
      <RulesMarketsSection />
      <OperationsSection />
      <ClosingCta />
      <PublicFooter />
    </div>
  );
};

export default Index;
