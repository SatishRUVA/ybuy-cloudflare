"use client";

import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { createContext, useContext, useEffect, useState } from "react";
import { soft, useCustomerMotion, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";

const DialogOpenContext = createContext(false);
type DialogRootProps = React.ComponentProps<typeof DialogPrimitive.Root>;

export function Dialog({
  open: controlledOpen,
  defaultOpen,
  onOpenChange,
  ...props
}: DialogRootProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen ?? false);
  const open = controlledOpen ?? uncontrolledOpen;
  const handleOpenChange = (nextOpen: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(nextOpen);
    onOpenChange?.(nextOpen);
  };

  return (
    <DialogOpenContext.Provider value={open}>
      <DialogPrimitive.Root {...props} open={open} onOpenChange={handleOpenChange} />
    </DialogOpenContext.Provider>
  );
}

export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

type DialogContentProps = React.ComponentPropsWithRef<typeof DialogPrimitive.Content> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Sticky footer actions (buttons). */
  footer?: React.ReactNode;
};

/**
 * Modal dialog: a bottom sheet on mobile, a centred card from md up. Focus is trapped, Esc
 * closes, focus returns to the trigger (Radix).
 */
export function DialogContent({
  title,
  description,
  footer,
  className,
  children,
  ...props
}: DialogContentProps) {
  const open = useContext(DialogOpenContext);
  const customerMotion = useCustomerMotion();
  const reducedMotion = useReducedMotionPreference();
  const [desktop, setDesktop] = useState(false);

  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(min-width: 48rem)");
    const update = () => setDesktop(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const content = (
    <>
      {customerMotion ? (
        <span
          aria-hidden="true"
          className="mx-auto mt-2 mb-1 h-1 w-10 shrink-0 rounded-full bg-border md:hidden"
        />
      ) : null}
      <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
        <div className="flex flex-col gap-1">
          <DialogPrimitive.Title className="text-title-lg text-foreground">{title}</DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className="text-body-md text-muted-foreground">
              {description}
            </DialogPrimitive.Description>
          ) : null}
        </div>
        <DialogPrimitive.Close
          aria-label="Close"
          className="-mt-1.5 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-low hover:text-foreground"
        >
          <X aria-hidden="true" className="size-5" />
        </DialogPrimitive.Close>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      {footer ? (
        <div
          className={cn(
            customerMotion
              ? "sticky bottom-0 flex shrink-0 flex-col-reverse gap-2 border-t border-border bg-card px-5 py-4 pb-safe-3 [&_a]:w-full [&_button]:w-full sm:static sm:mx-0 sm:mt-0 sm:flex-row sm:justify-end sm:pb-4 sm:[&_a]:w-auto sm:[&_button]:w-auto"
              : "flex flex-col-reverse gap-2 border-t border-border px-5 py-4 sm:flex-row sm:justify-end",
          )}
        >
          {footer}
        </div>
      ) : null}
    </>
  );

  const contentClassName = cn(
    "fixed inset-x-0 bottom-0 z-50 flex max-h-sheet flex-col rounded-t-xl bg-card shadow-sheet",
    "md:inset-auto md:top-1/2 md:left-1/2 md:w-full md:max-w-lg md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:shadow-raised",
    className,
  );

  if (!customerMotion) {
    return (
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-enter" />
        <DialogPrimitive.Content
          className={cn(contentClassName, "data-[state=open]:animate-sheet-up md:data-[state=open]:animate-enter")}
          {...(description ? {} : { "aria-describedby": undefined })}
          {...props}
        >
          {content}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    );
  }

  const transition = reducedMotion ? { duration: 0 } : soft;
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <DialogPrimitive.Portal forceMount>
          <DialogPrimitive.Overlay asChild forceMount>
            <motion.div
              initial={reducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={transition}
              className="fixed inset-0 z-50 bg-scrim"
            />
          </DialogPrimitive.Overlay>
          <DialogPrimitive.Content
            asChild
            forceMount
            {...(description ? {} : { "aria-describedby": undefined })}
            {...props}
          >
            <motion.div
              initial={reducedMotion ? false : { opacity: 0, y: desktop ? 8 : "100%", scale: desktop ? 0.98 : 1 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{
                opacity: 0,
                y: reducedMotion ? 0 : desktop ? 8 : "100%",
                scale: reducedMotion || !desktop ? 1 : 0.98,
              }}
              transition={transition}
              className={contentClassName}
            >
              {content}
            </motion.div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      ) : null}
    </AnimatePresence>
  );
}
