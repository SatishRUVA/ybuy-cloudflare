import { Banner } from "@/components/ui/banner";
import { LEGAL, type LegalDoc } from "@/lib/legal/content";

/** Body of a legal document, shared by the /legal/[doc] page and the in-app popup. */
export function LegalSections({ doc }: { doc: LegalDoc }) {
  const d = LEGAL[doc];
  return (
    <>
      <Banner tone="warning" title="Placeholder text: not legal advice and not final. Replace before launch." />
      {d.sections.map((s) => (
        <section key={s.heading} className="flex flex-col gap-2">
          <h2 className="text-title-lg text-foreground">{s.heading}</h2>
          <p className="text-body-md whitespace-pre-line text-foreground">{s.body}</p>
        </section>
      ))}
    </>
  );
}
