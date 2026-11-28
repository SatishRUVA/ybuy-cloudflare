import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils/cn";
import { CountBadge } from "./count-badge";
import { Tooltip } from "./tooltip";

type BaseProps = {
  icon: LucideIcon;
  /** Accessible name, required because the control has no visible text. Include counts. */
  label: string;
  badgeCount?: number;
  variant?: "outline" | "ghost" | "solid";
  className?: string;
};

type AsButton = BaseProps &
  Omit<ComponentPropsWithRef<"button">, "aria-label" | "children" | "className"> & {
    href?: undefined;
  };
type AsLink = BaseProps & { href: string; prefetch?: boolean };

const variants = {
  outline: "border border-border bg-card text-foreground hover:border-primary",
  ghost: "text-foreground hover:bg-surface-low",
  solid: "bg-card text-foreground shadow-card hover:bg-surface-low",
} as const;

/** 44px icon-only control (button or link) with an optional unread badge. */
export function IconButton(props: AsButton | AsLink) {
  const { icon: Icon, label, badgeCount = 0, variant = "outline", className } = props;
  const classes = cn(
    "relative inline-flex size-11 shrink-0 items-center justify-center rounded-full transition-[background-color,border-color,transform] duration-150 active:scale-95",
    variants[variant],
    className,
  );
  const content = (
    <>
      <Icon aria-hidden="true" className="size-5" />
      <CountBadge count={badgeCount} className="absolute -top-1 -right-1" />
    </>
  );

  if (props.href !== undefined) {
    return (
      <Link href={props.href} prefetch={props.prefetch} aria-label={label} className={classes}>
        {content}
      </Link>
    );
  }

  const {
    icon: _icon,
    label: _label,
    badgeCount: _badge,
    variant: _variant,
    className: _className,
    type,
    ...rest
  } = props;
  return (
    <Tooltip content={label}>
      <button type={type ?? "button"} aria-label={label} className={classes} {...rest}>
        {content}
      </button>
    </Tooltip>
  );
}
