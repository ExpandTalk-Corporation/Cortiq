import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Link } from "react-router-dom";
import { ArrowRight, Zap, Globe, Server, type LucideIcon } from "lucide-react";
import { BOT_CATEGORIES, BOT_CATEGORY_META, type BotCategory } from "@/lib/aiBotRegistry";
import { SectionHeader } from "./SectionHeader";
import { examplesFor } from "./botNames";
import { HERO_DAYS } from "@/data/homeSample";
import { CATEGORY_COLORS } from "./categoryColors";
import { Sparkline } from "./Sparkline";
import { ExampleTag } from "./BrowserFrame";
import { HeroDashboardMock } from "./HeroDashboardMock";
import { AI_TRAFFIC_ID } from "./copy";

// Bot names on this page come from the ingest registry, so the page only names bots CortIQ classifies.
const CATEGORY_STYLE: Record<BotCategory, { icon: LucideIcon; tag: string }> = {
  training: { icon: Server, tag: "Infrastructure cost" },
  agentic: { icon: Zap, tag: "Real user intent" },
  citation: { icon: Globe, tag: "Visibility signal" },
};

// The "1 in 33" figure at the top of this section links here; the footnote carries its full source sentence.
export const AI_TRAFFIC_SOURCE_ID = "ai-traffic-source";

// TollBit, State of the Bots H1 2026 (publisher sites on its network, self-identified bots only).
const REGIONS = [
  { value: "1 : 33", compare: "North America 1 : 93", label: "AI bot visits per human visit, median site" },
  { value: "179 : 1", compare: "North America 53 : 1", label: "AI assistant fetches per visitor they send back" },
  { value: "227 : 1", compare: "Q1 2026: 150 : 1", label: "The same exchange in Europe in Q2 2026" },
  { value: "41%", compare: "North America: 49% real-time fetches", label: "Of AI scraping in Europe is for training" },
];

export function AiTrafficSection() {
  return (
    <section id={AI_TRAFFIC_ID} className="py-20 px-4 scroll-mt-16">
      <div className="container mx-auto max-w-6xl">
        <SectionHeader
          title="Not all AI traffic is equal"
          intro="A training crawler and ChatGPT fetching your page for a real user look alike in a server log. CortIQ sorts every AI visit into one of three groups, server-side from the request or in the browser after consent."
        />
        <p className="mx-auto -mt-4 mb-12 max-w-3xl text-center text-xl md:text-2xl font-semibold text-foreground leading-snug">
          On European sites, one AI bot visit for every 33 human visits
          {/* Short reference next to the figure it sources; the full source sentence is the footnote under the Europe vs North America figures. */}
          <a href={`#${AI_TRAFFIC_SOURCE_ID}`} className="ml-1 align-super whitespace-nowrap text-xs font-normal text-muted-foreground underline underline-offset-2 hover:text-foreground">
            TollBit, H1 2026
          </a>
          .
        </p>
        <div className="mx-auto mb-12 max-w-3xl">
          <HeroDashboardMock />
        </div>
        <div className="grid md:grid-cols-3 gap-6">
          {BOT_CATEGORIES.map((category) => {
            const style = CATEGORY_STYLE[category];
            const Icon = style.icon;
            return (
              <Card key={category} className="border-t-4" style={{ borderTopColor: CATEGORY_COLORS[category].hex }}>
                <CardHeader>
                  <Badge variant="secondary" className="mb-2 self-start">{style.tag}</Badge>
                  <CardTitle className="flex items-center gap-2 text-xl">
                    <Icon className={`h-6 w-6 shrink-0 ${CATEGORY_COLORS[category].text}`} aria-hidden="true" />
                    {BOT_CATEGORY_META[category].label}
                  </CardTitle>
                  <CardDescription className="text-base">{BOT_CATEGORY_META[category].description}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex items-end justify-between gap-3">
                    <Sparkline
                      values={HERO_DAYS.map((d) => d[category])}
                      color={CATEGORY_COLORS[category].hex}
                      label={`Example trend for ${BOT_CATEGORY_META[category].label}`}
                    />
                    <ExampleTag />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    <span className="font-medium text-foreground">For example:</span> {examplesFor(category)}
                  </p>
                </CardContent>
              </Card>
            );
          })}
        </div>
        <div className="mt-16">
          <h3 className="text-2xl font-bold text-center mb-2">Europe gets read more and visited less</h3>
          <p className="text-center text-muted-foreground max-w-3xl mx-auto mb-8">
            Europe vs North America, first half of 2026. The lower the first ratio and the higher the others, the worse for the site.
          </p>
          <dl className="grid sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x border-y">
            {REGIONS.map((r) => (
              <div key={r.label} className="px-6 py-8">
                <dt className="sr-only">{r.label}</dt>
                <dd>
                  <div className="font-mono text-4xl md:text-5xl font-medium tracking-tight tabular text-foreground">{r.value}</div>
                  <p className="mt-3 text-sm font-medium text-foreground" aria-hidden="true">{r.label}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{r.compare}</p>
                </dd>
              </div>
            ))}
          </dl>
          <p id={AI_TRAFFIC_SOURCE_ID} className="mt-4 text-center text-sm text-muted-foreground max-w-prose mx-auto scroll-mt-24">
            Source: TollBit, State of the Bots H1 2026, median European publisher site on its network (North America: 1 in 93). Self-identified bots only.
          </p>
          <p className="mt-2 text-center text-sm text-muted-foreground max-w-prose mx-auto">
            Figures above: TollBit, State of the Bots H1 2026, publisher sites on its network. Counts only bots that identify themselves, so the real
            numbers are likely higher. Daily requests from AI agents grew by more than 1,700% in a year (Cloudflare, The Internet has a second
            audience, September 2026).
          </p>
        </div>
        <p className="mt-8 text-center text-sm text-muted-foreground max-w-3xl mx-auto">
          AI bots (excluding Googlebot) made up 4.2% of HTML requests in 2025 (Cloudflare Radar 2025 Year in Review), and training accounts for nearly 80% of AI crawling (Cloudflare, The crawl-to-click gap).
        </p>
        <div className="mt-6 text-center">
          <Link to="/features/ai/" className="inline-flex items-center text-primary font-medium hover:underline">
            How AI traffic is classified <ArrowRight className="ml-1 h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  );
}
