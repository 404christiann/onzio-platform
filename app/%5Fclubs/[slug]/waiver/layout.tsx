import type { ReactNode } from "react";
import { FullPageLinks } from "@/components/FullPageLinks";
import PublicFormLayout from "@/components/PublicFormLayout";

export default function WaiverLayout({ children }: { children: ReactNode }) {
  return (
    <PublicFormLayout>
      <FullPageLinks />
      {children}
    </PublicFormLayout>
  );
}
