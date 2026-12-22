// TUFFUI (https://tuffui.com) · MIT License · Copyright (c) 2026 TUFFUI contributors
// Shell, Panel, Button and the segmented control, trimmed to what this page uses. See LICENSE-TUFFUI.txt.
import type { ComponentProps, HTMLAttributes, ReactNode } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

/** Outer frame. Labels sit in its padding, content in panels. */
export function Shell({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("shell", className)} {...props} />;
}

export function Panel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("panel", className)} {...props} />;
}

export function Button({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" className={cn("button-quiet", className)} {...props} />;
}

export function SegmentedControl<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T | null;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: ReactNode }>;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex items-center gap-0.5 rounded-full bg-foreground/[0.045] p-0.5", className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={cn(
            "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap select-none transition-[background,color,box-shadow] duration-150 ease-(--ease-ui-out)",
            option.value === value ? "bg-surface-inset text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.06),0_0_0_1px_var(--segment-edge)]" : "text-foreground/60 hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
