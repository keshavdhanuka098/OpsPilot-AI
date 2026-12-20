import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input
    ref={ref}
    className={cn("h-10 w-full rounded-md border border-line bg-elevated px-3 text-[13px] text-ivory placeholder:text-mute/70 transition-colors hover:border-gold/30 focus:border-gold/60 focus:outline-none", className)}
    {...p}
  />
));
Input.displayName = "Input";
