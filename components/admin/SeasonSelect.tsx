import { AdminSelect, AdminSelectOption } from "@/components/admin/AdminSelect";
import { AdminSkeletonRegion } from "@/components/admin/AdminSkeletonRegion";
import { Skeleton } from "@/components/ui/skeleton";
import type { DBSeason } from "@/lib/db-types";

type SeasonSelectProps = {
  seasons: DBSeason[];
  value: string;
  onChange: (seasonId: string) => void;
  label?: string;
  disabled?: boolean;
  loading?: boolean;
  className?: string;
};

export default function SeasonSelect({
  seasons,
  value,
  onChange,
  label,
  disabled = false,
  loading = false,
  className = "",
}: SeasonSelectProps) {
  if (loading) {
    return (
      <div className="flex flex-col gap-1.5">
        {label && (
          <span className="font-body text-sm font-medium text-foreground">
            {label}
          </span>
        )}
        <AdminSkeletonRegion label="Loading seasons" className={className}>
          <Skeleton className="h-11 w-full min-w-[156px] rounded-xl" />
        </AdminSkeletonRegion>
      </div>
    );
  }

  const select = (
    <AdminSelect
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      className={className}
    >
      {seasons.length === 0 && (
        <AdminSelectOption value="">No seasons available</AdminSelectOption>
      )}
      {seasons.map((season) => (
        <AdminSelectOption key={season.id} value={season.id}>
          {season.label}{season.active ? " (Active)" : ""}
        </AdminSelectOption>
      ))}
    </AdminSelect>
  );

  if (!label) return select;

  return (
    <label className="flex flex-col gap-1.5">
      <span
        className="font-body text-sm font-medium text-foreground"
      >
        {label}
      </span>
      {select}
    </label>
  );
}
