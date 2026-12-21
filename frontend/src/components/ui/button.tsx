import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[6px] font-sans font-medium tracking-[0.005em] transition-[color,background-color,border-color,box-shadow,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100 ease-royal disabled:pointer-events-none disabled:opacity-40 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        gold: "bg-gold text-obsidian hover:bg-gold-pale hover:shadow-[0_6px_20px_-8px_rgba(201,169,110,0.55)]",
        outline: "border border-line text-ivory hover:border-gold/60 hover:bg-ivory/[0.04]",
        ghost: "text-mute hover:bg-ivory/5 hover:text-ivory",
        subtle: "border border-line bg-elevated text-ivory hover:border-gold/40",
        danger: "border border-critical/50 bg-critical/10 text-critical hover:bg-critical/20",
      },
      size: {
        sm: "h-8 px-3 text-[12px]",
        md: "h-10 px-4 text-[13px]",
        lg: "h-12 px-6 text-[14px]",
        icon: "h-9 w-9 text-[12px]",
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
