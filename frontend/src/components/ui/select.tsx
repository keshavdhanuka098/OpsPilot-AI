import * as S from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const Select = S.Root;
export const SelectValue = S.Value;

export const SelectTrigger = forwardRef<ElementRef<typeof S.Trigger>, ComponentPropsWithoutRef<typeof S.Trigger>>(
  ({ className, children, ...p }, ref) => (
    <S.Trigger
      ref={ref}
      className={cn("flex h-10 min-w-0 items-center justify-between gap-2 [&>span:first-child]:truncate whitespace-nowrap rounded-md border border-line bg-elevated px-3 text-[13px] text-ivory transition-colors hover:border-gold/40 data-[placeholder]:text-mute", className)}
      {...p}
    >
      {children}
      <S.Icon>
        <ChevronDown size={14} className="text-mute" />
      </S.Icon>
    </S.Trigger>
  ),
);
SelectTrigger.displayName = "SelectTrigger";

export const SelectContent = forwardRef<ElementRef<typeof S.Content>, ComponentPropsWithoutRef<typeof S.Content>>(
  ({ className, children, ...p }, ref) => (
    <S.Portal>
      <S.Content
        ref={ref}
        position="popper"
        sideOffset={6}
        className={cn("z-[75] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-lg border border-gold/25 bg-charcoal p-1 shadow-card animate-pop-in", className)}
        {...p}
      >
        <S.Viewport>{children}</S.Viewport>
      </S.Content>
    </S.Portal>
  ),
);
SelectContent.displayName = "SelectContent";

export const SelectItem = forwardRef<ElementRef<typeof S.Item>, ComponentPropsWithoutRef<typeof S.Item>>(
  ({ className, children, ...p }, ref) => (
    <S.Item
      ref={ref}
      className={cn("relative flex cursor-pointer select-none items-center rounded-md py-2 pl-8 pr-3 text-[13px] text-ivory outline-none data-[highlighted]:bg-gold/10 data-[highlighted]:text-gold", className)}
      {...p}
    >
      <S.ItemIndicator className="absolute left-2.5">
        <Check size={13} className="text-gold" />
      </S.ItemIndicator>
      <S.ItemText>{children}</S.ItemText>
    </S.Item>
  ),
);
SelectItem.displayName = "SelectItem";
