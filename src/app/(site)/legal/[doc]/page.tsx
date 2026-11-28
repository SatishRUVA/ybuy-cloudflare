import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { LegalSections } from "@/components/legal/legal-sections";
import { LEGAL, LEGAL_DOCS, type LegalDoc } from "@/lib/legal/content";

export const dynamicParams = false;
export function generateStaticParams() {
  return LEGAL_DOCS.map((doc) => ({ doc }));
}

type Props = { params: Promise<{ doc: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { doc } = await params;
  const d = LEGAL[doc as LegalDoc];
  return d ? { title: d.title } : {};
}

/** /legal/terms and /legal/privacy. The text is a marked placeholder until counsel supplies the real documents. */
export default async function LegalPage({ params }: Props) {
  const { doc } = await params;
  const d = LEGAL[doc as LegalDoc];
  if (!d) notFound();
  return (
    <PageContainer className="flex max-w-3xl flex-col gap-6 py-8">
      <h1 className="text-headline-lg text-foreground">{d.title}</h1>
      <LegalSections doc={doc as LegalDoc} />
    </PageContainer>
  );
}
