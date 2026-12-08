import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * Rounded panel with the standard surface color and border. min-w-0: inside a grid or flex row a
 * card shrinks to the screen instead of growing to fit a long name or a wide table (which made
 * whole pages scroll sideways on phones).
 */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("min-w-0 rounded-card border border-border bg-surface", className)}
      {...props}
    />
  );
}
