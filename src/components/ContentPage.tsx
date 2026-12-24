import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Info, AlertTriangle, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import PublicNavigation from "@/components/PublicNavigation";
import PublicFooter from "@/components/PublicFooter";
import { ScrollRegion } from "@/components/ScrollRegion";
import { useSEO } from "@/hooks/useSEO";
import { seoFor, SITE_ORIGIN } from "@/marketing-routes";
import type { Block, ContentPageData, Term } from "@/content/types";

// Renders `[label](href)` as links, `code` spans and **bold**; everything else is plain text.
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[4] !== undefined) {
      out.push(<strong key={m.index} className="text-foreground font-semibold">{m[4]}</strong>);
    } else if (m[3] !== undefined) {
      out.push(<code key={m.index} className="px-1.5 py-0.5 rounded bg-muted font-mono text-[0.9em]">{m[3]}</code>);
    } else if (m[2].startsWith("/")) {
      out.push(<Link key={m.index} to={m[2]} className="text-primary underline underline-offset-4">{m[1]}</Link>);
    } else {
      out.push(<a key={m.index} href={m[2]} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-4">{m[1]}</a>);
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Text without the inline link, code and bold markers. */
const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[`*]/g, "");

const CHROME = {
  en: { home: "Home", related: "Related", onThisPage: "On this page", table: "Table", code: "Code example" },
  sv: { home: "Start", related: "Relaterat", onThisPage: "På sidan", table: "Tabell", code: "Kodexempel" },
};

function renderBlock(block: Block, i: number, chrome: (typeof CHROME)["en"]) {
  switch (block.type) {
    case "table":
      return (
        <ScrollRegion key={i} label={`${chrome.table}: ${block.head.map(plain).filter(Boolean).join(", ")}`} className="rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                {block.head.map((h, j) => <th key={j} scope="col" className="px-3 py-2 text-left font-semibold align-top">{inline(h)}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y">
              {block.rows.map((row, j) => (
                <tr key={j}>
                  {row.map((cell, k) => <td key={k} className="px-3 py-2 align-top text-muted-foreground leading-relaxed">{inline(cell)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      );
    case "p":
      return <p key={i} className="text-muted-foreground leading-relaxed">{inline(block.text)}</p>;
    case "list":
      return (
        <ul key={i} className="list-disc pl-6 space-y-2 text-muted-foreground">
          {block.items.map((item, j) => <li key={j}>{inline(item)}</li>)}
        </ul>
      );
    case "steps":
      return (
        <ol key={i} className="list-decimal pl-6 space-y-2 text-muted-foreground">
          {block.items.map((item, j) => <li key={j}>{inline(item)}</li>)}
        </ol>
      );
    case "code":
      return (
        <ScrollRegion as="pre" key={i} label={chrome.code} className="rounded-lg bg-muted p-4 text-sm font-mono">
          <code>{block.code}</code>
        </ScrollRegion>
      );
    case "terms":
      return (
        <dl key={i} className="divide-y border-y">
          {block.items.map((t) => (
            <div key={t.id} id={t.id} className="py-5 scroll-mt-24 space-y-2">
              <dt className="text-lg font-semibold">
                <a href={`#${t.id}`} className="hover:text-primary">{t.term}</a>
              </dt>
              <dd className="text-muted-foreground leading-relaxed">{inline(t.definition)}</dd>
              {t.formula && (
                <dd className="text-sm">
                  <span className="font-medium">Formula: </span>
                  <code className="px-1.5 py-0.5 rounded bg-muted font-mono text-[0.9em]">{t.formula}</code>
                </dd>
              )}
              {t.ga4 && (
                <dd className="text-sm text-muted-foreground">
                  <span className="font-medium text-foreground">GA4: </span>{inline(t.ga4)}
                </dd>
              )}
            </div>
          ))}
        </dl>
      );
    case "note": {
      const warning = block.tone === "warning";
      const Icon = warning ? AlertTriangle : Info;
      return (
        <div key={i} className={`flex gap-3 rounded-lg border p-4 text-sm ${warning ? "border-amber-500/40 bg-amber-500/5" : "border-primary/30 bg-primary/5"}`}>
          <Icon className={`h-5 w-5 flex-shrink-0 ${warning ? "text-amber-500" : "text-primary"}`} />
          <p className="leading-relaxed">{inline(block.text)}</p>
        </div>
      );
    }
  }
}

export default function ContentPage({ page }: { page: ContentPageData }) {
  useSEO(seoFor(page.path));
  const lang = page.lang ?? "en";
  const chrome = CHROME[lang];
  useEffect(() => {
    if (lang === "en") return;
    // The prerendered HTML already carries the language; this covers client-side navigation.
    document.documentElement.lang = lang;
    return () => { document.documentElement.lang = "en"; };
  }, [lang]);

  const crumbs = [{ label: chrome.home, path: "/" }, ...page.breadcrumb];
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.label, item: SITE_ORIGIN + c.path })),
  };
  const terms = page.sections.flatMap((s) => s.blocks.flatMap((b): Term[] => (b.type === "terms" ? b.items : [])));
  const termSetLd = terms.length > 0 && {
    "@context": "https://schema.org",
    "@type": "DefinedTermSet",
    "@id": SITE_ORIGIN + page.path,
    name: page.h1,
    hasDefinedTerm: terms.map((t) => ({
      "@type": "DefinedTerm",
      "@id": `${SITE_ORIGIN}${page.path}#${t.id}`,
      name: t.term,
      description: plain(t.definition),
      inDefinedTermSet: SITE_ORIGIN + page.path,
    })),
  };

  return (
    <div className="min-h-screen bg-background">
      <PublicNavigation />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }} />
      {termSetLd && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(termSetLd) }} />}

      <div className="container mx-auto px-4 py-12 max-w-6xl">
        <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted-foreground">
          <ol className="flex flex-wrap items-center gap-1">
            {crumbs.map((c, i) => (
              <li key={c.path} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="h-3.5 w-3.5" aria-hidden />}
                {i === crumbs.length - 1 ? (
                  <span aria-current="page" className="text-foreground">{c.label}</span>
                ) : (
                  <Link to={c.path} className="hover:text-primary">{c.label}</Link>
                )}
              </li>
            ))}
          </ol>
        </nav>

        <header className="mb-12 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <Badge variant="secondary">{page.eyebrow}</Badge>
            {page.status && <Badge variant="outline">{page.status}</Badge>}
          </div>
          <h1 className="text-4xl md:text-5xl font-bold tracking-tight mb-4">{page.h1}</h1>
          <p className="text-xl text-muted-foreground leading-relaxed">{inline(page.lead)}</p>
        </header>

        <div className="grid lg:grid-cols-[1fr_220px] gap-12">
          <article className="space-y-12 min-w-0">
            {page.sections.map((s) => (
              <section key={s.id} id={s.id} className="space-y-4 scroll-mt-24">
                <h2 className="text-2xl font-bold">{s.heading}</h2>
                {s.blocks.map((b, i) => renderBlock(b, i, chrome))}
              </section>
            ))}

            {page.related && page.related.length > 0 && (
              <section className="border-t pt-8">
                <h2 className="text-lg font-semibold mb-4">{chrome.related}</h2>
                <ul className="grid sm:grid-cols-2 gap-2">
                  {page.related.map((r) => (
                    <li key={r.path}>
                      <Link to={r.path} className="inline-flex items-center gap-1 text-primary hover:underline">
                        {r.label} <ArrowRight className="h-4 w-4" />
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {page.cta !== false && <div className="rounded-lg bg-primary/5 p-8 text-center">
              <h2 className="text-2xl font-bold mb-3">Try it on your own site</h2>
              <p className="text-muted-foreground mb-6">CortIQ is free during the beta.</p>
              <Button asChild size="lg">
                <Link to="/auth">Create free account <ArrowRight className="ml-2 h-4 w-4" /></Link>
              </Button>
            </div>}
          </article>

          <aside className="hidden lg:block">
            <nav aria-label="On this page" className="sticky top-24 text-sm">
              <p className="font-semibold mb-3">{chrome.onThisPage}</p>
              <ul className="space-y-2 text-muted-foreground">
                {page.sections.map((s) => (
                  <li key={s.id}><a href={`#${s.id}`} className="hover:text-primary">{s.heading}</a></li>
                ))}
              </ul>
            </nav>
          </aside>
        </div>
      </div>
      <PublicFooter />
    </div>
  );
}
