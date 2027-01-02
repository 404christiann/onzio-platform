import { AdminPanel } from "@/components/admin/AdminPage";

export function SignupsLoadError({ what }: { what: string }) {
  return (
    <AdminPanel role="alert">
      <p className="font-body text-sm font-semibold text-foreground">We could not load {what}.</p>
      <p className="mt-1 text-sm text-muted-foreground">Reload the page to try again.</p>
    </AdminPanel>
  );
}
