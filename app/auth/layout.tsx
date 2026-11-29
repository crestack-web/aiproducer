import { Suspense } from "react";
import { ApLoader } from "@/components/loading-states";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={<ApLoader label="Loading" />}
    >
      {children}
    </Suspense>
  );
}
