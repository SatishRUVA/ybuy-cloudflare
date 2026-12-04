import { renderAgreementPdf } from "./agreement-pdf";

describe("renderAgreementPdf", () => {
  it("produces a one-page PDF containing the booking reference", () => {
    const bytes = renderAgreementPdf(["YBUY RENTAL AGREEMENT", "Reference: BK-7K4Q2M"]);
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/Type /Page ");
    expect(text).toContain("Reference: BK-7K4Q2M");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("escapes PDF metacharacters", () => {
    const text = new TextDecoder().decode(renderAgreementPdf(["Cost (50%) \\ done"]));
    expect(text).toContain("Cost \\(50%\\) \\\\ done");
  });
});
