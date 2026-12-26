import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { bibliography } from "@/lib/bibliography/service";
import { GET } from "./route";

vi.mock("@/lib/bibliography/service", () => ({ bibliography: vi.fn() }));
vi.mock("@/lib/workspace", async (original) => {
  const surface = await original<typeof import("@/lib/workspace")>();
  return { ...surface, workspaceStorage: () => surface.adHocStorage("/unused") };
});

it("isolates inline PDFs from the app origin and prevents content sniffing", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "paper-route-test-"));
  try {
    const file = path.join(directory, "paper.pdf");
    const bytes = Buffer.from("%PDF-1.7\n%%EOF");
    await fs.writeFile(file, bytes);
    vi.mocked(bibliography).mockReturnValue({ paper: async () => ({ file, bytes: bytes.length }), read: vi.fn(), run: vi.fn() });
    const response = await GET(new Request("http://localhost:3000/api/bibliography/paper?key=paper2026test", { headers: { host: "localhost:3000" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
