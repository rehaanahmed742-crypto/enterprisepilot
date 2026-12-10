import * as React from "react";
import { cn } from "cn";

function BrandMark({
  className,
  inverted = false,
}: {
  className?: string;
  inverted?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-lg border",
        inverted
          ? "border-white/15 bg-white/10 text-white"
          : "border-[#14191f]/10 bg-[#14191f] text-white",
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="size-4"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M5 7.5H13.5M5 12H11M5 16.5H13.5"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <circle cx="17.5" cy="7.5" r="2" fill="#47b4cc" />
        <circle cx="17.5" cy="16.5" r="2" stroke="currentColor" strokeWidth="1.75" />
        <path
          d="M17.5 9.5V14.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

export { BrandMark };
