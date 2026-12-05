export const SectionHeader = ({ title, intro }: { title: string; intro: string }) => (
  <div className="max-w-3xl mx-auto text-center mb-12">
    <h2 className="text-4xl md:text-[3.25rem] font-display font-bold leading-[1.08] mb-5 text-balance">{title}</h2>
    <p className="text-lg text-muted-foreground leading-relaxed max-w-[62ch] mx-auto text-pretty">{intro}</p>
  </div>
);
