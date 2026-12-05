import { useRef, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SectionHeader } from "./SectionHeader";
import { MarketsPanel, RoutingFlowPanel } from "./RoutingSection";
import { LegalPanel } from "./LegalSection";
import { ROUTING_HEADER, ROUTING_ID } from "./copy";

// Routing, markets and legal in one section. Every panel is force-mounted and only hidden, so the prerendered
// HTML (SEO, the marketing bot-claims test) keeps all text; Radix gives the tabs arrow-key navigation.
type Tab = "engine" | "markets" | "legal";

export function RulesMarketsSection() {
  const [tab, setTab] = useState<Tab>("engine");
  const list = useRef<HTMLDivElement>(null);
  const engineTab = useRef<HTMLButtonElement>(null);
  // The link lives in the Legal panel, which hides on the switch: move focus to the engine tab so it does not fall to <body>.
  const showRouting = () => {
    setTab("engine");
    requestAnimationFrame(() => engineTab.current?.focus({ preventScroll: true }));
    list.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <section id={ROUTING_ID} className="py-20 px-4 bg-muted/30 border-y scroll-mt-16">
      <div className="container mx-auto max-w-6xl">
        <SectionHeader {...ROUTING_HEADER} />
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
          <div ref={list} className="mb-10 flex justify-center scroll-mt-24">
            <TabsList className="h-auto flex-wrap">
              <TabsTrigger ref={engineTab} value="engine">How the engine decides</TabsTrigger>
              <TabsTrigger value="markets">Markets</TabsTrigger>
              <TabsTrigger value="legal">How we read the rules</TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="engine" forceMount className="data-[state=inactive]:hidden"><RoutingFlowPanel /></TabsContent>
          <TabsContent value="markets" forceMount className="data-[state=inactive]:hidden"><MarketsPanel /></TabsContent>
          <TabsContent value="legal" forceMount className="data-[state=inactive]:hidden"><LegalPanel onShowRouting={showRouting} /></TabsContent>
        </Tabs>
      </div>
    </section>
  );
}
