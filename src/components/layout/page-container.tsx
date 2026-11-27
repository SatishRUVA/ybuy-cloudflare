import { cn } from "@/lib/utils/cn";

/** 1280px max content width; 16px page margin on mobile, 32px from lg (design doc). */
export function PageContainer({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn("mx-auto w-full max-w-page px-4 lg:px-8", className)}>{children}</div>;
}
