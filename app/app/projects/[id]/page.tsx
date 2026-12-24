"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { ApLoader } from "@/components/loading-states";

export default function ProjectRedirect() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  useEffect(() => {
    if (id) router.replace(`/app/studio/${id}`);
  }, [id, router]);
  return <ApLoader label="Opening Studio" />;
}
