import * as S from "@radix-ui/react-switch";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const Switch = forwardRef<ElementRef<typeof S.Root>, ComponentPropsWithoutRef<typeof S.Root>>(
  ({ className, ...p }, ref) => (
    <S.Root
      ref={ref}
      className={cn("relative h-6 w-11 shrink-0 rounded-full border border-line bg-elevated transition-colors data-[state=checked]:border-gold data-[state=checked]:bg-gold/25 disabled:opacity-40", className)}
      {...p}
    >
      <S.Thumb className="block h-4 w-4 translate-x-1 rounded-full bg-mute transition-transform data-[state=checked]:translate-x-6 data-[state=checked]:bg-gold" />
    </S.Root>
  ),
);
Switch.displayName = "Switch";
