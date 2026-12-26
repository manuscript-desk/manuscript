import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { SiteHeader } from "@/components/site-header";
import { ExperimentMap } from "@/experiment-map/experiment-map";
import { tokenForHost } from "@/experiment-map/server/hub.ts";

export const dynamic = "force-dynamic";

export const metadata = { title: "Experiment Map" };

export default async function ExperimentMapPage() {
  const token = tokenForHost(await headers());
  if (token === null) notFound();
  return (
    <>
      <meta name="board-token" content={token} />
      <SiteHeader crumbs={[{ label: "Experiment Map" }]} />
      <ExperimentMap token={token} />
    </>
  );
}
