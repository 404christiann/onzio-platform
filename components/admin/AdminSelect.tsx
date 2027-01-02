import { IconCaretDown } from "@/components/admin/icons";
import { ADMIN_INPUT_CLASS } from "@/components/admin/form-styles";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";

/**
 * The admin's one dropdown: the device's own <select>, drawn to match the text boxes beside it (ADMIN_INPUT_CLASS) and
 * carrying the approved admin caret. The end padding comes last because the input's `px-*` would otherwise win and let
 * a long choice run underneath the caret.
 */
const ADMIN_SELECT_CLASS =
  "cursor-pointer text-ellipsis pr-10 focus-visible:ring-2 focus-visible:ring-ring/15";

function AdminSelect({ className, ...props }: Omit<React.ComponentProps<typeof NativeSelect>, "chevronIcon">) {
  return (
    <NativeSelect
      chevronIcon={IconCaretDown}
      className={cn(ADMIN_INPUT_CLASS, ADMIN_SELECT_CLASS, className)}
      {...props}
    />
  );
}

export { AdminSelect, NativeSelectOption as AdminSelectOption };
