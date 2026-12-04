"use client";

import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select, type SelectOption } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export type ReasonOption = SelectOption;

type ReasonCodeDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  reasonLabel?: string;
  options: readonly ReasonOption[];
  requireCode?: boolean;
  onCancel: () => void;
  onConfirm: (reason: { code: string; note: string }) => void;
};

/** Shared reason + code dialog; the note is required for every staff action that changes state. */
export function ReasonCodeDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  reasonLabel = "Reason code",
  options,
  requireCode = true,
  onCancel,
  onConfirm,
}: ReasonCodeDialogProps) {
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");

  function confirm() {
    if ((requireCode && !code) || !note.trim()) return;
    onConfirm({ code, note: note.trim() });
    setCode("");
    setNote("");
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onCancel() : undefined)}>
      <DialogContent title={title} description={description} footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={confirm}
            disabled={(requireCode && !code) || !note.trim()}
          >
            {confirmLabel}
          </Button>
        </>
      }>
        <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md bg-surface-low p-3 text-body-sm text-muted-foreground">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>This action is recorded in the audit log with your staff account.</span>
          </div>
          <label className="grid gap-2">
            <span className="text-label-md text-foreground">{reasonLabel}</span>
            <Select
              options={options}
              value={code}
              onValueChange={setCode}
              placeholder="Select a reason"
              aria-label={reasonLabel}
            />
          </label>
          <label className="grid gap-2">
            <span className="text-label-md text-foreground">Note</span>
            <Textarea
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Explain why this action is needed"
              aria-label="Note"
              rows={3}
            />
          </label>
        </div>
      </DialogContent>
    </Dialog>
  );
}
