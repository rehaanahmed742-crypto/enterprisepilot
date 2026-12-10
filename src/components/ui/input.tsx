import * as React from "react";
import { cn } from "cn";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "flex h-11 w-full min-w-0 rounded-lg border border-input bg-surface px-3 py-1.5 text-sm text-foreground transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-faint focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/15 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-raised disabled:opacity-60 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 sm:h-9",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
