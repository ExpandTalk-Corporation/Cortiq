import { Button } from "@/components/ui/button";
import { Link } from "react-router-dom";
import { ArrowRight, Mail } from "lucide-react";

export function ClosingCta() {
  return (
    <section className="py-20 px-4 bg-primary text-primary-foreground">
      <div className="container mx-auto max-w-3xl text-center">
        <h2 className="text-4xl md:text-[3.25rem] font-display font-bold leading-[1.08] mb-4 text-balance">Know what kind of traffic you have</h2>
        <p className="text-lg opacity-95 mb-8">
          CortIQ is free during beta. Create an account and add your site, or ask Expandtalk Corporation AB a question first.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link to="/auth">
            <Button size="lg" variant="secondary" className="group">
              Create free account
              <ArrowRight className="ml-2 h-4 w-4 group-hover:translate-x-1 transition-transform motion-reduce:transition-none" />
            </Button>
          </Link>
          <Link to="/contact/">
            <Button size="lg" variant="outline" className="bg-transparent border-white/40 text-white hover:bg-white/10 hover:text-white">
              <Mail className="mr-2 h-4 w-4" aria-hidden="true" />
              Contact us
            </Button>
          </Link>
        </div>
      </div>
    </section>
  );
}
