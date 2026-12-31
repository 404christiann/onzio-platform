import type { ReactNode } from "react";

// Every sign-up, response and waiver screen holds family data. ph-no-capture keeps the whole section out
// of session replay and click capture; display: contents leaves the page layout as it was.
export default function SignupsLayout({ children }: { children: ReactNode }) {
  return <div className="ph-no-capture contents">{children}</div>;
}
