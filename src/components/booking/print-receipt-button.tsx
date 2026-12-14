"use client";

import { Button } from "@/components/ui/button";

export function PrintReceiptButton() {
  return <Button variant="accent" className="print:hidden" onClick={() => window.print()}>Print or save as PDF</Button>;
}
