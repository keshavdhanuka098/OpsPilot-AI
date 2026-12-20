import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const Sheet = D.Root;
export const SheetClose = D.Close;
export const SheetTitle = forwardRef<ElementRef<typeof D.Title>, ComponentPropsWithoutRef<typeof D.Title>>(
  ({ className, ...p }, ref) => (
    <D.Title ref={ref} className={cn("font-display text-[24px] font-semibold uppercase tracking-[0.04em] text-ivory", className)} {...p} />
  ),
);
SheetTitle.displayName = "SheetTitle";
export const SheetDescription = D.Description;

/** Side panel used for context-sensitive inspectors and the mobile navigation drawer. */
export const SheetContent = forwardRef<
  ElementRef<typeof D.Content>,
  ComponentPropsWithoutRef<typeof D.Content> & { side?: "right" | "left"; width?: string }
>(({ className, children, side = "right", width = "max-w-md", ...p }, ref) => (
  <D.Portal>
    <D.Overlay className="fixed inset-0 z-[60] bg-obsidian/70 backdrop-blur-[2px] data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out" />
    <D.Content
      ref={ref}
      className={cn(
        "fixed inset-y-0 z-[61] flex w-full flex-col border-gold/20 bg-charcoal shadow-card focus:outline-none",
        side === "right"
          ? "right-0 border-l data-[state=open]:animate-slide-in-right data-[state=closed]:animate-slide-out-right"
          : "left-0 border-r data-[state=open]:animate-slide-in-left data-[state=closed]:animate-slide-out-left",
        width,
        className,
      )}
      {...p}
    >
      {children}
      <D.Close
        aria-label="Close panel"
        className="absolute right-4 top-4 rounded-md p-1.5 text-mute transition-colors hover:bg-ivory/5 hover:text-ivory"
      >
        <X size={16} />
      </D.Close>
    </D.Content>
  </D.Portal>
));
SheetContent.displayName = "SheetContent";
