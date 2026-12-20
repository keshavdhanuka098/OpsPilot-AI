import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef, type HTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

const Overlay = forwardRef<ElementRef<typeof D.Overlay>, ComponentPropsWithoutRef<typeof D.Overlay>>(
  ({ className, ...p }, ref) => (
    <D.Overlay
      ref={ref}
      className={cn("fixed inset-0 z-[70] bg-obsidian/75 backdrop-blur-sm data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out", className)}
      {...p}
    />
  ),
);
Overlay.displayName = "Overlay";

export const DialogContent = forwardRef<ElementRef<typeof D.Content>, ComponentPropsWithoutRef<typeof D.Content> & { wide?: boolean }>(
  ({ className, children, wide, ...p }, ref) => (
    <D.Portal>
      <Overlay />
      <D.Content
        ref={ref}
        className={cn(
          "fixed left-1/2 top-1/2 z-[71] max-h-[90vh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-gold/25 bg-charcoal p-6 shadow-card",
          wide ? "max-w-3xl" : "max-w-lg",
          "data-[state=open]:animate-zoom-in data-[state=closed]:animate-zoom-out",
          className,
        )}
        {...p}
      >
        {children}
        <D.Close
          aria-label="Close dialog"
          className="absolute right-4 top-4 rounded-md p-1.5 text-mute transition-colors hover:bg-ivory/5 hover:text-ivory"
        >
          <X size={16} />
        </D.Close>
      </D.Content>
    </D.Portal>
  ),
);
DialogContent.displayName = "DialogContent";

export const DialogHeader = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("mb-5 flex flex-col gap-1.5 pr-8", className)} {...p} />
);
export const DialogFooter = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => (
  <div className={cn("mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...p} />
);
export const DialogTitle = forwardRef<ElementRef<typeof D.Title>, ComponentPropsWithoutRef<typeof D.Title>>(
  ({ className, ...p }, ref) => (
    <D.Title ref={ref} className={cn("font-display text-[26px] font-semibold uppercase tracking-[0.04em] text-ivory", className)} {...p} />
  ),
);
DialogTitle.displayName = "DialogTitle";
export const DialogDescription = forwardRef<ElementRef<typeof D.Description>, ComponentPropsWithoutRef<typeof D.Description>>(
  ({ className, ...p }, ref) => <D.Description ref={ref} className={cn("text-[14px] leading-relaxed text-mute", className)} {...p} />,
);
DialogDescription.displayName = "DialogDescription";
