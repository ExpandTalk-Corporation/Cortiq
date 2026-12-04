export const SectionHeader = ({ title, intro }: { title: string; intro: string }) => (
  <div className="max-w-3xl mx-auto text-center mb-12">
    <h2 className="text-3xl md:text-4xl font-bold mb-4 text-balance">{title}</h2>
    <p className="text-lg text-muted-foreground leading-relaxed">{intro}</p>
  </div>
);
