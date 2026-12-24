import type { ElementType, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

interface Props extends HTMLAttributes<HTMLElement> {
  /** What the region holds; screen readers announce it when the region gets focus. */
  label: string;
  as?: ElementType;
}

/** A box that scrolls sideways when its content is too wide. Focusable, so the arrow keys can scroll it (WCAG 2.1.1). */
export function ScrollRegion({ label, as: Tag = "div", className, ...props }: Props) {
  return (
    <Tag
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn("overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      {...props}
    />
  );
}
