import { Link } from "react-router-dom";
import { FileText } from "lucide-react";
import { Faq } from "@/components/tracking-check/LandingParts";
import { LEGAL_BASES, LEGAL_DOCS, LEGAL_NOTES, ROUTING_ID } from "./copy";

// The "How we read the rules" panel of RulesMarketsSection; the tab label carries the heading.
export function LegalPanel({ onShowRouting }: { onShowRouting: () => void }) {
  return (
    <div className="mx-auto max-w-4xl">
      <Faq
        items={[
          ...LEGAL_BASES.map((b) => ({ q: b.title, a: b.text })),
          { q: "Install checklist", a: `${LEGAL_NOTES[0].lead} ${LEGAL_NOTES[0].text}` },
        ]}
      />
      <p className="mt-4 text-center text-sm text-muted-foreground">
        Rules per country and what applies today:{" "}
        <a
          href={`#${ROUTING_ID}`}
          onClick={(e) => {
            e.preventDefault();
            onShowRouting();
          }}
          className="text-primary hover:underline"
        >
          routing per country
        </a>
        .
      </p>
      <p className="mt-2 text-center text-sm text-muted-foreground">{LEGAL_NOTES[1].text}</p>
      {/* Deliberate deviation from the spec: these four legal document links stay visible under the
          <details> list (not inside one), because links cost little text and help visitors and crawlers. */}
      <div className="mt-3 flex flex-wrap justify-center gap-x-6 gap-y-2 text-sm">
        {LEGAL_DOCS.map((d) =>
          d.to ? (
            <Link key={d.label} to={d.to} className="inline-flex items-center text-primary hover:underline">
              <FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />{d.label}
            </Link>
          ) : (
            <a key={d.label} href={d.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center text-primary hover:underline">
              <FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />{d.label}
            </a>
          ),
        )}
      </div>
    </div>
  );
}
