import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { vi } from "vitest";
import { createPdfPreviewService, type PdfPreviewService } from "./preview";

export const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=", "base64");

export class FakeHelper extends EventEmitter {
  pid = 42;
  stdin = new PassThrough();
  stdout = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  input: Promise<Buffer>;

  constructor() {
    super();
    this.input = (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of this.stdin) chunks.push(chunk);
      return Buffer.concat(chunks);
    })();
  }

  kill = vi.fn((signal: NodeJS.Signals) => {
    this.killed = true;
    queueMicrotask(() => this.close(null, signal));
    return true;
  });

  close(code: number | null = 0, signal: NodeJS.Signals | null = null, bytes: Buffer | undefined = code === 0 ? png : undefined) {
    this.exitCode = code;
    this.signalCode = signal;
    if (bytes) this.stdout.write(bytes);
    this.stdout.end();
    this.emit("close", code, signal);
  }
}

type Options = Parameters<typeof createPdfPreviewService>[0];
type Spawner = NonNullable<Options["spawner"]>;

export async function previewFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "figure-preview-test-"));
  const figures = path.join(root, "figures");
  const folder = path.join(root, "helper");
  const helperPath = path.join(folder, "pdfthumb");
  const cache = path.join(root, ".manuscript", "figure-previews");
  await fs.mkdir(figures);
  await fs.mkdir(folder, { mode: 0o700 });
  await fs.writeFile(helperPath, "", { mode: 0o500 });

  const started = new EventEmitter();
  const children: FakeHelper[] = [];
  const services: PdfPreviewService[] = [];
  const spawner = vi.fn<Spawner>(() => {
    const child = new FakeHelper();
    children.push(child);
    started.emit("spawn");
    return child as unknown as ReturnType<Spawner>;
  });
  const at = async (index: number) => {
    if (!children[index]) await new Promise<void>((resolve) => {
      const check = () => {
        if (!children[index]) return;
        started.off("spawn", check);
        resolve();
      };
      started.on("spawn", check);
    });
    return children[index];
  };
  return {
    root, folder, helperPath, figures, cache, spawner, at,
    write: (file: string, text = file) => fs.writeFile(path.join(figures, file), text),
    entries: () => fs.readdir(cache).catch(() => []),
    service(options: Partial<Options> = {}) {
      const service = createPdfPreviewService({ root, platform: "darwin", helperPath, previewVersion: "test-version", spawner, readRss: async () => null, ...options });
      services.push(service);
      return service;
    },
    async cleanup() {
      for (const service of services) service.shutdown();
      await fs.rm(root, { recursive: true, force: true });
    },
  };
}
