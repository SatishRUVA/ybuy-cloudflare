"use client";

import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";
import { ReportReasonSchema, type Report } from "@/lib/safety/schema";

const reasons = [
  { value: "scam_fraud", label: "Scam or fraud" },
  { value: "unsafe_or_banned_item", label: "Unsafe or banned item" },
  { value: "harassment", label: "Harassment" },
  { value: "not_as_described", label: "Not as described" },
  { value: "uses_my_photos", label: "Uses my photos" },
  { value: "other", label: "Other" },
];

export function ReportButton({ targetType, targetId, label = "Report" }: {
  targetType: Report["target_type"];
  targetId: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("scam_fraud");
  const [details, setDetails] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit() {
    const parsed = ReportReasonSchema.safeParse(reason);
    if (!parsed.success) {
      setError("Choose a reason.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await apiCall("/api/reports", { body: { target_type: targetType, target_id: targetId, reason: parsed.data, details } });
      setSent(true);
      setOpen(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {sent ? <Banner tone="success" title="Report sent to Trust & Safety." /> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><Button variant="secondary">{label}</Button></DialogTrigger>
        <DialogContent
          title={label}
          description="Tell us what happened."
          footer={<>
            <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
            <Button loading={pending} onClick={() => void submit()}>Send report</Button>
          </>}
        >
          <div className="flex flex-col gap-4">
            {error ? <Banner tone="error" title={error} /> : null}
            <FormField label="What's wrong?" required>
              {(control) => <Select {...control} options={reasons} value={reason} onValueChange={setReason} />}
            </FormField>
            <FormField label="Details" optional>
              {(control) => <Textarea {...control} maxLength={1000} value={details} onChange={(event) => setDetails(event.target.value)} />}
            </FormField>
            <div className="rounded-md bg-surface-low p-4 text-body-md text-foreground">
              <p className="text-title-md">What happens</p>
              <ul className="list-disc pl-5">
                <li>Trust &amp; Safety receives your report.</li>
                <li>We may contact you for more details.</li>
              </ul>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
