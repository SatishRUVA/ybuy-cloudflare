"use client";

import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef } from "react";
import { CircleAlert, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { Toaster as Sonner, toast, useSonner, type Action, type ToastT } from "sonner";
import { snappy, useReducedMotionPreference } from "@/lib/ui/motion";
import { cn } from "@/lib/utils/cn";
import { SuccessCheck } from "./success-check";

function isAction(value: ToastT["action"] | ToastT["cancel"]): value is Action {
  return Boolean(value && typeof value === "object" && "label" in value && "onClick" in value);
}

function renderToastValue(value: ToastT["title"] | ToastT["description"]) {
  return typeof value === "function" ? value() : value;
}

function MotionToast({ item, reducedMotion }: { item: ToastT; reducedMotion: boolean }) {
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAt = useRef(0);
  const remaining = useRef(0);
  const hover = useRef(false);
  const focused = useRef(false);
  const dismiss = useCallback(() => toast.dismiss(item.id), [item.id]);
  const schedule = useCallback((duration: number) => {
    startedAt.current = Date.now();
    timeout.current = setTimeout(dismiss, duration);
  }, [dismiss]);
  const pause = useCallback(() => {
    if (timeout.current === null) return;
    clearTimeout(timeout.current);
    timeout.current = null;
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
  }, []);
  const resume = useCallback(() => {
    if (timeout.current !== null || remaining.current <= 0) return;
    schedule(remaining.current);
  }, [schedule]);
  useEffect(() => {
    const duration = item.duration ?? 4_000;
    if (item.type === "loading" || !Number.isFinite(duration)) return;
    remaining.current = duration;
    schedule(duration);
    return () => {
      if (timeout.current !== null) clearTimeout(timeout.current);
      timeout.current = null;
    };
  }, [item.duration, item.type, schedule]);

  const title = renderToastValue(item.title);
  const description = renderToastValue(item.description);
  const icon =
    item.icon ??
    (item.type === "success" ? (
      <SuccessCheck className="size-5" />
    ) : item.type === "warning" ? (
      <TriangleAlert className="size-5" />
    ) : item.type === "error" ? (
      <CircleAlert className="size-5" />
    ) : item.type === "loading" ? (
      <LoaderCircle className={cn("size-5", !reducedMotion && "animate-spin")} />
    ) : item.type === "info" ? (
      <Info className="size-5" />
    ) : null);
  return (
    <motion.div
      layout={!reducedMotion}
      initial={reducedMotion ? false : { opacity: 0, y: 14, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
      transition={reducedMotion ? { duration: 0 } : snappy}
      role={item.type === "error" ? "alert" : "status"}
      aria-atomic="true"
      data-testid={item.testId}
      style={item.style}
      onMouseEnter={() => {
        hover.current = true;
        pause();
      }}
      onMouseLeave={() => {
        hover.current = false;
        if (!focused.current) resume();
      }}
      onFocusCapture={() => {
        focused.current = true;
        pause();
      }}
      onBlurCapture={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        focused.current = false;
        if (!hover.current) resume();
      }}
      className={cn(
        "flex w-full items-center gap-3 rounded-lg bg-foreground px-4 py-3 text-white shadow-raised",
        item.className,
        item.classNames?.toast,
      )}
    >
      {icon ? <span aria-hidden="true" className="shrink-0">{icon}</span> : null}
      {item.jsx ?? (
        <span className={cn("min-w-0 flex-1", item.classNames?.content)}>
          {title ? (
            <span className={cn("block text-title-md", item.classNames?.title)}>{title}</span>
          ) : null}
          {description ? (
            <span
              className={cn(
                "block text-body-md text-surface-highest",
                item.descriptionClassName,
                item.classNames?.description,
              )}
            >
              {description}
            </span>
          ) : null}
        </span>
      )}
      {item.cancel ? (
        <ToastAction
          action={item.cancel}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md px-3 text-label-md text-white underline-offset-4 hover:underline",
            item.classNames?.cancelButton,
          )}
        />
      ) : null}
      {item.action ? (
        <ToastAction
          action={item.action}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md px-3 text-label-md text-white underline-offset-4 hover:underline",
            item.classNames?.actionButton,
          )}
        />
      ) : null}
      {item.closeButton ? (
        <button
          type="button"
          aria-label="Close notification"
          onClick={() => toast.dismiss(item.id)}
          className={cn(
            "inline-flex size-11 shrink-0 items-center justify-center rounded-full text-white hover:bg-white/10",
            item.classNames?.closeButton,
          )}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      ) : null}
    </motion.div>
  );
}

function ToastAction({
  action,
  className,
}: {
  action: ToastT["action"] | ToastT["cancel"];
  className: string;
}) {
  if (isAction(action)) {
    return (
      <button
        type="button"
        className={className}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    );
  }
  return action ?? null;
}

function MotionToastList() {
  const { toasts } = useSonner();
  const reducedMotion = useReducedMotionPreference();
  const visible = toasts.filter((item) => !item.delete).slice(0, 3);
  if (visible.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Notifications"
      className="toast-stack-position fixed inset-x-4 z-60 flex flex-col gap-2 md:inset-auto md:right-4 md:w-96"
    >
      <AnimatePresence initial={false}>
        {visible.map((item) => (
          <MotionToast key={item.id} item={item} reducedMotion={reducedMotion} />
        ))}
      </AnimatePresence>
    </div>
  );
}

/** App-wide toast host (screen 14 §3). Trigger with `toast.success(…)` from "sonner". */
export function Toaster() {
  const pathname = usePathname();
  const staffRoute =
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/control" ||
    pathname.startsWith("/control/") ||
    pathname === "/support" ||
    pathname.startsWith("/support/") ||
    pathname === "/supervisor" ||
    pathname.startsWith("/supervisor/") ||
    pathname === "/data-portal" ||
    pathname.startsWith("/data-portal/");

  return (
    <>
      <Sonner
        className={staffRoute ? undefined : "hidden"}
        position="bottom-right"
        duration={staffRoute ? 4_000 : Number.POSITIVE_INFINITY}
        visibleToasts={3}
        offset={{ bottom: 88, right: 16 }}
        mobileOffset={{ bottom: 88 }}
        icons={{
          success: <SuccessCheck className="size-5" />,
          warning: <TriangleAlert aria-hidden="true" className="size-5" />,
          error: <CircleAlert aria-hidden="true" className="size-5" />,
          info: <Info aria-hidden="true" className="size-5" />,
        }}
        toastOptions={{
          unstyled: true,
          classNames: {
            toast:
              "flex w-full items-center gap-3 rounded-lg bg-foreground px-4 py-3 text-white shadow-raised md:w-96",
            title: "text-title-md",
            description: "text-body-md text-surface-highest",
            actionButton:
              "ml-auto inline-flex min-h-11 items-center rounded-md px-3 text-label-md text-white underline-offset-4 hover:underline",
            closeButton: "text-white",
          },
        }}
      />
      {staffRoute ? null : <MotionToastList />}
    </>
  );
}
