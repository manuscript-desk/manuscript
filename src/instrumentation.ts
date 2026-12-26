export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { backup } = await import("@/lib/backup");
    const { openStorage, workspace, WorkspaceUnavailable } = await import("@/lib/workspace");
    const { closeExperimentMaps } = await import("@/experiment-map/server/store");
    process.once("SIGTERM", closeExperimentMaps);
    process.once("SIGINT", closeExperimentMaps);
    const { pdfPreviews } = await import("@/lib/figures/preview");
    try {
      const ws = workspace();
      const storage = openStorage(ws);
      await storage.state.ensure();
      backup(ws);
      await pdfPreviews(storage).prune().catch(() => {});
    } catch (error) { if (!(error instanceof WorkspaceUnavailable)) throw error; }
  }
}
