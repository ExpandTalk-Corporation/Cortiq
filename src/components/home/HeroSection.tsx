import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import heroAvif1280 from "@/assets/hero/hero-1280.avif";
import heroAvif1983 from "@/assets/hero/hero-1983.avif";
import heroWebp1280 from "@/assets/hero/hero-1280.webp";
import heroWebp1983 from "@/assets/hero/hero-1983.webp";
import heroMobileAvif from "@/assets/hero/hero-mobile-900.avif";
import heroMobileWebp from "@/assets/hero/hero-mobile-900.webp";
import heroMobileJpg from "@/assets/hero/hero-mobile-900.jpg";
import { ArrowRight, ShieldCheck, Shield, Cookie, Code, Sparkles } from "lucide-react";

// Hero: one full-bleed photo that fills the first screen under the 4rem nav. Its left edge fades to
// --hero-surface, so a gradient in the same colour keeps the copy readable. The beta note sits in the trust row.
export function HeroSection() {
  return (
    <section className="relative overflow-hidden border-b bg-hero-surface flex flex-col xl:flex-row xl:items-center xl:min-h-[calc(100svh-4rem)]">
      {/* Below xl: text, then the photo. From xl the photo is the backdrop. */}
      <picture className="order-last xl:order-none">
        <source media="(min-width: 1280px)" type="image/avif" srcSet={`${heroAvif1280} 1280w, ${heroAvif1983} 1983w`} sizes="100vw" />
        <source media="(min-width: 1280px)" type="image/webp" srcSet={`${heroWebp1280} 1280w, ${heroWebp1983} 1983w`} sizes="100vw" />
        <source type="image/avif" srcSet={heroMobileAvif} />
        <source type="image/webp" srcSet={heroMobileWebp} />
        <img
          src={heroMobileJpg}
          width={900}
          height={584}
          alt="An analyst reviews web traffic dashboards in an office overlooking a city waterfront"
          // React 18 only passes the attribute through in lowercase.
          {...({ fetchpriority: "high" } as Record<string, string>)}
          className="block w-full h-auto xl:absolute xl:inset-0 xl:h-full xl:object-cover xl:object-right dark:xl:brightness-75"
        />
      </picture>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 hidden xl:block w-[55%] bg-gradient-to-r from-hero-surface via-hero-surface/90 to-transparent"
      />

      <div className="container mx-auto relative z-10 w-full px-4 pt-12 pb-12 xl:py-24">
        <div className="max-w-2xl xl:max-w-[36rem] text-center xl:text-left mx-auto xl:mx-0">
          <h1 className="font-display text-[2.5rem] md:text-6xl xl:text-[4rem] font-bold leading-[1.02] tracking-[-0.025em] mb-6 text-foreground text-balance">
            Understand more. Convert better. Respect privacy.
          </h1>
          <p className="text-lg md:text-xl text-foreground/80 mb-8 leading-relaxed max-w-[52ch] mx-auto xl:mx-0">
            Measure your audience, see which AI agents visit and why, and find where your tags stop counting conversions, with consent and
            privacy controls built in. EU-hosted.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center xl:justify-start items-center">
            <Link to="/tracking-check/">
              <Button size="lg" className="group">
                <ShieldCheck className="mr-2 h-4 w-4" aria-hidden="true" />
                Check your tracking
                <ArrowRight className="ml-2 h-4 w-4 group-hover:translate-x-1 transition-transform motion-reduce:transition-none" aria-hidden="true" />
              </Button>
            </Link>
            <Link to="/auth">
              <Button variant="outline" size="lg" className="bg-background">
                Create free account
              </Button>
            </Link>
          </div>
          <ul className="mt-6 flex flex-wrap justify-center xl:justify-start gap-x-6 gap-y-2 text-sm font-medium text-foreground/70">
            <li className="flex items-center"><Sparkles className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />Free during beta</li>
            <li className="flex items-center"><Shield className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />EU-hosted</li>
            <li className="flex items-center"><Cookie className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />Cookieless mode</li>
            <li className="flex items-center"><Code className="h-4 w-4 mr-2 text-primary" aria-hidden="true" />REST API + MCP</li>
          </ul>
        </div>
      </div>
    </section>
  );
}
