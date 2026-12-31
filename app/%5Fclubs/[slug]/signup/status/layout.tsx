import type { ReactNode } from "react";
import { FullPageLinks } from "@/components/FullPageLinks";

export default function SignupStatusLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <FullPageLinks />
      {children}
    </>
  );
}
