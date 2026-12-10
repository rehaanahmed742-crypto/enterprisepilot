import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";

const Select = React.forwardRef<
  HTMLSelectElement,
  React.ComponentPropsWithoutRef<"select"> & { containerClassName?: string }
>(({ className, containerClassName, children, ...props }, ref) => {
  return (
    <div className={cn("relative w-full min-w-0", containerClassName)}>
      <select
        ref={ref}
        data-slot="select"
        className={cn(
          "flex h-11 w-full min-w-0 appearance-none rounded-lg border border-input bg-surface py-1.5 pr-8 pl-3 text-sm text-foreground transition-[border-color,box-shadow] duration-150 outline-none focus-visible:border-brand focus-visible:ring-3 focus-visible:ring-brand/15 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-raised disabled:opacity-60 sm:h-9",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </div>
  );
});
Select.displayName = "Select";

export { Select };
