import { cva, type VariantProps } from "class-variance-authority";
import { Button as ButtonPrimitive } from "@base-ui/react/button";

import { cn } from "@/lib/utils";

// Every size grows to a 44px touch target on phones, and the standard size is the 38px the admin's Save buttons use, so
// buttons that sit side by side are the same height with the same corners.
const buttonStyles = cva(
  "admin-press inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[10px] text-sm font-medium transition-[color,background-color,border-color,box-shadow,opacity,transform,scale] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-xs hover:bg-primary/90",
        destructive:
          "bg-destructive text-white shadow-xs hover:bg-destructive/90 focus-visible:ring-destructive/20",
        // Onzio brand accent (#0eb547) for primary/affirmative actions —
        // Save, Sign in, Create. `destructive` is now reserved for genuinely
        // destructive actions (Delete/Remove) and error states.
        brand:
          "bg-brand text-brand-foreground shadow-xs hover:bg-brand/90 focus-visible:ring-brand/20",
        outline:
          "border border-border bg-background text-foreground shadow-xs hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80",
        ghost: "text-foreground hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 min-h-[38px] px-4 py-2 has-[>svg]:px-3 max-md:min-h-11",
        sm: "h-8 gap-1.5 px-3 has-[>svg]:px-2.5 max-md:min-h-11",
        lg: "h-10 px-6 has-[>svg]:px-4 max-md:min-h-11",
        icon: "size-9 max-md:min-h-11 max-md:min-w-11",
        "icon-sm": "size-8 max-md:min-h-11 max-md:min-w-11",
        "icon-lg": "size-10 max-md:min-h-11 max-md:min-w-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

// Merged here, so a caller's size (such as `min-h-11` beside a text box) replaces the button's own instead of competing with it.
// Pass extra classes as `className`; classes added around the result are not merged.
const buttonVariants = (props?: Parameters<typeof buttonStyles>[0]) => cn(buttonStyles(props));

type ButtonProps = ButtonPrimitive.Props &
  VariantProps<typeof buttonStyles> & {
    ref?: React.RefObject<HTMLButtonElement | null>;
  };

function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  );
}

export { Button, buttonVariants };
