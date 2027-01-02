// Guided admin form controls consume protected light/dark tokens only.
// Shared readable labels and 44px controls keep editing comfortable on phones
// without changing public/auth primitive defaults. The 9px block padding makes a
// text box exactly 44px, the height of the buttons that sit beside it.

export const ADMIN_INPUT_CLASS =
  "min-h-11 w-full rounded-xl border border-input bg-card px-3.5 py-[9px] font-body text-base text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-ring focus:ring-2 focus:ring-ring/15";

export const ADMIN_LABEL_CLASS =
  "mb-2 block font-body text-sm font-medium leading-5 text-foreground";
