import * as T from "@radix-ui/react-tabs";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const Tabs = T.Root;

export const TabsList = forwardRef<ElementRef<typeof T.List>, ComponentPropsWithoutRef<typeof T.List>>(
  ({ className, ...p }, ref) => (
    <T.List ref={ref} className={cn("flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]", className)} {...p} />
  ),
);
TabsList.displayName = "TabsList";

export const TabsTrigger = forwardRef<ElementRef<typeof T.Trigger>, ComponentPropsWithoutRef<typeof T.Trigger>>(
  ({ className, ...p }, ref) => (
    <T.Trigger
      ref={ref}
      className={cn(
        "relative -mb-px shrink-0 border-b-2 border-transparent px-4 py-2.5 font-mono text-[11px] uppercase tracking-[0.16em] text-mute transition-colors hover:text-ivory data-[state=active]:border-gold data-[state=active]:text-gold",
        className,
      )}
      {...p}
    />
  ),
);
TabsTrigger.displayName = "TabsTrigger";

export const TabsContent = forwardRef<ElementRef<typeof T.Content>, ComponentPropsWithoutRef<typeof T.Content>>(
  ({ className, ...p }, ref) => <T.Content ref={ref} className={cn("pt-5 focus:outline-none data-[state=active]:animate-fade-in", className)} {...p} />,
);
TabsContent.displayName = "TabsContent";
