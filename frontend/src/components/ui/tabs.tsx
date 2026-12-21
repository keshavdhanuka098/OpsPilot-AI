import * as T from "@radix-ui/react-tabs";
import { forwardRef, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const Tabs = T.Root;

export const TabsList = forwardRef<ElementRef<typeof T.List>, ComponentPropsWithoutRef<typeof T.List>>(
  ({ className, children, ...p }, ref) => {
    const bar = useRef<HTMLSpanElement>(null);
    // Slide one indicator under whichever trigger Radix marks active.
    useLayoutEffect(() => {
      const el = bar.current!;
      const list = el.parentElement!;
      const place = () => {
        const on = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
        el.style.opacity = on ? "1" : "0";
        if (on) el.style.transform = `translateX(${on.offsetLeft}px) scaleX(${on.offsetWidth})`;
      };
      place();
      const changes = new MutationObserver(place);
      changes.observe(list, { subtree: true, childList: true, characterData: true, attributeFilter: ["data-state"] });
      const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
      size?.observe(list);
      return () => { changes.disconnect(); size?.disconnect(); };
    }, []);
    return (
      <T.List ref={ref} className={cn("relative flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]", className)} {...p}>
        {children}
        <span ref={bar} aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left bg-gold transition-transform duration-300 ease-royal" />
      </T.List>
    );
  },
);
TabsList.displayName = "TabsList";

export const TabsTrigger = forwardRef<ElementRef<typeof T.Trigger>, ComponentPropsWithoutRef<typeof T.Trigger>>(
  ({ className, ...p }, ref) => (
    <T.Trigger
      ref={ref}
      className={cn(
        "relative shrink-0 px-4 py-2.5 text-[13px] font-medium text-mute transition-colors hover:text-ivory data-[state=active]:text-ivory",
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
