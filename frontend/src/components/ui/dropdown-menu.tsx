import * as M from "@radix-ui/react-dropdown-menu";
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from "react";
import { cn } from "../../lib/utils";

export const DropdownMenu = M.Root;
export const DropdownMenuTrigger = M.Trigger;

export const DropdownMenuContent = forwardRef<ElementRef<typeof M.Content>, ComponentPropsWithoutRef<typeof M.Content>>(
  ({ className, sideOffset = 8, ...p }, ref) => (
    <M.Portal>
      <M.Content
        ref={ref}
        sideOffset={sideOffset}
        className={cn("z-[75] min-w-[12rem] overflow-hidden rounded-lg border border-gold/25 bg-charcoal p-1.5 shadow-card origin-[var(--radix-dropdown-menu-content-transform-origin)] data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out", className)}
        {...p}
      />
    </M.Portal>
  ),
);
DropdownMenuContent.displayName = "DropdownMenuContent";

export const DropdownMenuItem = forwardRef<ElementRef<typeof M.Item>, ComponentPropsWithoutRef<typeof M.Item>>(
  ({ className, ...p }, ref) => (
    <M.Item
      ref={ref}
      className={cn("flex cursor-pointer select-none items-center gap-2.5 rounded-md px-3 py-2 text-[13px] text-ivory outline-none transition-colors data-[disabled]:opacity-40 data-[highlighted]:bg-gold/10 data-[highlighted]:text-gold", className)}
      {...p}
    />
  ),
);
DropdownMenuItem.displayName = "DropdownMenuItem";

export const DropdownMenuLabel = ({ className, ...p }: ComponentPropsWithoutRef<typeof M.Label>) => (
  <M.Label className={cn("px-3 py-2 app-label", className)} {...p} />
);
export const DropdownMenuSeparator = () => <M.Separator className="my-1 h-px bg-line" />;
