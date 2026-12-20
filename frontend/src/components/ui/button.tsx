import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[6px] font-mono uppercase tracking-[0.14em] transition-all duration-200 ease-royal disabled:pointer-events-none disabled:opacity-40 active:scale-[0.98] [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        gold: "bg-gold text-obsidian hover:bg-gold-pale shadow-[0_0_0_1px_rgba(201,169,110,0.4)] hover:shadow-glow",
        outline: "border border-gold/40 text-ivory hover:border-gold hover:bg-gold/10",
        ghost: "text-mute hover:bg-ivory/5 hover:text-ivory",
        subtle: "border border-line bg-elevated text-ivory hover:border-gold/40",
        danger: "border border-critical/50 bg-critical/10 text-critical hover:bg-critical/20",
      },
      size: {
        sm: "h-8 px-3 text-[10.5px]",
        md: "h-10 px-4 text-[11px]",
        lg: "h-12 px-6 text-[12px]",
        icon: "h-9 w-9 text-[11px]",
      },
    },
    defaultVariants: { variant: "outline", size: "md" },
  },
);

type Props = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { className, variant, size, asChild, type, ...props },
  ref,
) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      ref={ref}
      type={asChild ? undefined : (type ?? "button")}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
});
