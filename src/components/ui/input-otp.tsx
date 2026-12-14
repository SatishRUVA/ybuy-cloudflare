"use client";

// Adapted from shadcn/ui input-otp (MIT): https://ui.shadcn.com/docs/components/input-otp
import { OTPInput, OTPInputContext } from "input-otp";
import { useContext, type ComponentProps } from "react";
import { cn } from "@/lib/utils/cn";

export function InputOTP({ containerClassName, ...props }: ComponentProps<typeof OTPInput>) {
  return <OTPInput containerClassName={cn("flex items-center gap-3", containerClassName)} {...props} />;
}

export function InputOTPGroup({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex gap-1", className)} {...props} />;
}

export function InputOTPSlot({ index }: { index: number }) {
  const slot = useContext(OTPInputContext)?.slots[index];
  return (
    <div
      data-active={slot?.isActive}
      className="relative flex size-12 items-center justify-center rounded-md border border-input bg-card text-title-lg data-[active=true]:border-primary data-[active=true]:ring-2 data-[active=true]:ring-primary"
    >
      {slot?.char}
      {slot?.hasFakeCaret ? <span className="h-5 w-px animate-pulse bg-foreground motion-reduce:animate-none" /> : null}
    </div>
  );
}
