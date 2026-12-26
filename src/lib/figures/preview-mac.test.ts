import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createDeflate } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { buildPdfThumb, pdfThumbPath } from "../../../mac/pdfthumb";
import { serveFigurePreview } from "@/app/api/figures/preview/route";
import { openStorage, workspace } from "../workspace/index.ts";
import { createPdfPreviewService, isValidPreviewPng, pdfThumbHelperEnv, pdfThumbJailProfile, PDF_PREVIEW_LIMITS, SELF_TEST_PDF } from "./preview";

const appDir = appRoot();
const exec = promisify(execFile);
const NO_ENV = pdfThumbHelperEnv();
const SANDBOX = "/usr/bin/sandbox-exec";
const toolSource = `
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let file = URL(fileURLWithPath: CommandLine.arguments[2])
if CommandLine.arguments[1] == "jpeg" {
    let kind = CommandLine.arguments[3]
    let width = CommandLine.arguments.count > 4 ? Int(CommandLine.arguments[4])! : 640
    let height = CommandLine.arguments.count > 5 ? Int(CommandLine.arguments[5])! : 480
    let grey = kind == "grey"
    let colourSpace = grey ? CGColorSpaceCreateDeviceGray() : CGColorSpaceCreateDeviceRGB()
    let alpha = grey ? CGImageAlphaInfo.none : CGImageAlphaInfo.noneSkipLast
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                        space: colourSpace, bitmapInfo: alpha.rawValue)!
    ctx.setFillColor(gray: 0.1, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let destination = CGImageDestinationCreateWithURL(file as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
    let options = [kCGImagePropertyJFIFDictionary: [kCGImagePropertyJFIFIsProgressive: kind == "progressive"]]
    CGImageDestinationAddImage(destination, ctx.makeImage()!, options as CFDictionary)
    precondition(CGImageDestinationFinalize(destination))
} else {
    let source = CGImageSourceCreateWithURL(file as CFURL, nil)!
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)!
    let width = image.width
    let height = image.height
    var pixels = [UInt8](repeating: 0, count: width * height * 4)
    pixels.withUnsafeMutableBytes { data in
        let ctx = CGContext(data: data.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    func rgb(_ x: Int, _ y: Int) -> [Int] {
        let start = (y * width + x) * 4
        return pixels[start..<(start + 3)].map(Int.init)
    }
    func corners(_ x: Int, _ y: Int) -> [[Int]] {
        return [rgb(x, y), rgb(width - 1 - x, y), rgb(x, height - 1 - y), rgb(width - 1 - x, height - 1 - y)]
    }
    let dark = stride(from: 0, to: pixels.count, by: 4).filter {
        pixels[$0] < 200 || pixels[$0 + 1] < 200 || pixels[$0 + 2] < 200
    }.count
    let values: [String: Any] = ["width": width, "height": height, "dark": dark,
                                  "corners": corners(0, 0), "inside": corners(width / 10, height / 10)]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: values))
}
`;

const jailArgs = (helper: string) => ["-p", pdfThumbJailProfile(helper), helper,
  String(PDF_PREVIEW_LIMITS.px), String(PDF_PREVIEW_LIMITS.capMB), String(PDF_PREVIEW_LIMITS.wallS)];

function stream(dictionary: string, bytes: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`<< ${dictionary} /Length ${bytes.length} >>\nstream\n`), bytes, Buffer.from("\nendstream")]);
}

function buildPdf(objects: Buffer[], prefixBeforeLast?: Buffer): Buffer {
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets = ["0000000000 65535 f \n"];
  let length = chunks[0].length;
  for (const [index, object] of objects.entries()) {
    if (prefixBeforeLast && index === objects.length - 1) {
      chunks.push(prefixBeforeLast);
      length += prefixBeforeLast.length;
    }
    offsets.push(String(length).padStart(10, "0") + " 00000 n \n");
    const entry = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from("\nendobj\n")]);
    length += entry.length;
    chunks.push(entry);
  }
  chunks.push(Buffer.from(`xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

function onePage(page: string, content: string, image?: Buffer): Buffer {
  return buildPdf([
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from(`<< /Type /Page /Parent 2 0 R ${page} /Contents 4 0 R >>`),
    stream("", Buffer.from(content)),
    ...(image ? [image] : []),
  ]);
}

async function deflateChunks(write: (push: (chunk: Buffer) => Promise<void>) => Promise<void>): Promise<Buffer> {
  const deflate = createDeflate({ level: 1 });
  const parts: Buffer[] = [];
  deflate.on("data", (chunk: Buffer) => parts.push(chunk));
  const done = once(deflate, "end");
  const push = async (chunk: Buffer) => {
    if (!deflate.write(chunk)) await once(deflate, "drain");
  };
  await write(push);
  deflate.end();
  await done;
  return Buffer.concat(parts);
}

function makeDash300(): Buffer {
  const lines = ["0.5 w [0.0005 0.0005] 0 d"];
  for (let i = 0; i < 300; i++) lines.push(`10 ${10 + i * 2} m 600 ${10 + i * 2} l S`);
  return onePage("/MediaBox [0 0 612 792]", lines.join("\n"));
}

function patchJpegSof0(jpeg: Buffer, width: number, height: number): Buffer {
  const patched = Buffer.from(jpeg);
  for (let i = 0; i + 8 < patched.length; i++) {
    if (patched[i] === 0xff && patched[i + 1] === 0xc0) {
      patched.writeUInt16BE(height, i + 5);
      patched.writeUInt16BE(width, i + 7);
      return patched;
    }
  }
  throw new Error("SOF0 marker not found in JPEG.");
}

async function makeFlate768Orphan(): Promise<Buffer> {
  const block = Buffer.alloc(1024 * 1024, 0x20);
  const compressed = await deflateChunks(async (push) => {
    for (let i = 0; i < 768; i++) await push(block);
  });
  return buildPdf([
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>"),
    stream("/Filter /FlateDecode", compressed),
  ], Buffer.from("(\n"));
}

let cachedPath40m: Promise<Buffer> | undefined;
function makePath40m(): Promise<Buffer> {
  return cachedPath40m ??= (async () => {
    const chunk = Buffer.from("10 10 l\n20 20 l\n".repeat(50_000));
    const compressed = await deflateChunks(async (push) => {
      await push(Buffer.from("0 0 m\n"));
      for (let i = 0; i < 400; i++) await push(chunk);
      await push(Buffer.from("f*\n"));
    });
    return buildPdf([
      Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
      Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
      Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>"),
      stream("/Filter /FlateDecode", compressed),
    ]);
  })();
}

function makeForms24(): Buffer {
  const objects: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /F0 5 0 R >> >> /Contents 4 0 R >>"),
    stream("", Buffer.from("/F0 Do")),
  ];
  for (let level = 0; level < 24; level++) {
    const nextObject = 6 + level;
    if (level < 23) {
      objects.push(stream(`/Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /XObject << /F${level + 1} ${nextObject} 0 R >> >>`, Buffer.from(`/F${level + 1} Do /F${level + 1} Do`)));
    } else {
      objects.push(stream("/Type /XObject /Subtype /Form /BBox [0 0 200 200]", Buffer.from("0 0 m 200 200 l S")));
    }
  }
  return buildPdf(objects);
}

type PngStats = { width: number; height: number; dark: number; corners: number[][]; inside: number[][] };
const white = [255, 255, 255];
const MB = 1024 * 1024;
const garbagePdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(4096)]);

describe.skipIf(process.platform !== "darwin")("native figure previews", () => {
  let scratch: string;
  let helper: string;
  let utility: string;
  const sample = path.join(import.meta.dirname, "fixtures/sample-matplotlib.pdf");

  beforeAll(async () => {
    scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pdfthumb-test-")));
    helper = await fs.realpath(pdfThumbPath(appDir)).catch(() => buildPdfThumb(appDir));
    const code = path.join(scratch, "image-tool.swift");
    utility = path.join(scratch, "image-tool");
    await fs.writeFile(code, toolSource);
    await exec("/usr/bin/swiftc", ["-O", code, "-o", utility], { timeout: 30_000 });
  }, 90_000);

  afterAll(async () => { if (scratch) await fs.rm(scratch, { recursive: true, force: true }); });

  async function timedRender(pdf: Buffer) {
    const started = performance.now();
    const run = exec("/usr/bin/time", ["-l", SANDBOX, ...jailArgs(helper)], {
      encoding: "buffer", maxBuffer: PDF_PREVIEW_LIMITS.stdoutBytes, cwd: "/", env: NO_ENV,
    });
    run.child.stdin?.on("error", () => {});
    run.child.stdin?.end(pdf);
    const result = await run.then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }))
      .catch((error: { code: number | string | null; stdout: Buffer; stderr: Buffer }) => error);
    return {
      code: result.code,
      png: result.stdout,
      ms: performance.now() - started,
      peak: Number(/(\d+)\s+peak memory footprint/.exec(result.stderr.toString())?.[1]),
    };
  }

  async function inspectPng(name: string, bytes: Buffer): Promise<PngStats> {
    expect(isValidPreviewPng(bytes)).toBe(true);
    const file = path.join(scratch, `${name}.png`);
    await fs.writeFile(file, bytes);
    const { stdout } = await exec(utility, ["inspect", file], { timeout: 5000 });
    return JSON.parse(stdout);
  }

  it("B.1: renders the real matplotlib PDF at 1536 pixels with a white page and dark plot", async () => {
    const rendered = await timedRender(await fs.readFile(sample));
    expect(rendered.code).toBe(0);
    expect(rendered.peak).toBeGreaterThan(0);
    const pixels = await inspectPng("matplotlib", rendered.png);
    expect(Math.max(pixels.width, pixels.height)).toBe(1536);
    expect(pixels.corners).toEqual([white, white, white, white]);
    expect(pixels.dark).toBeGreaterThan(100);
  });

  it("renders a real PNG when the helper itself lives under /private/tmp", async () => {
    const tmpBase = await fs.realpath(await fs.mkdtemp(path.join("/tmp", "pdfthumb-tmp-helper-")));
    const tmpHelperDir = path.join(tmpBase, "bin");
    await fs.mkdir(tmpHelperDir, { mode: 0o700 });
    const tmpHelper = path.join(tmpHelperDir, "pdfthumb");
    await fs.copyFile(helper, tmpHelper);
    await fs.chmod(tmpHelper, 0o500);
    const realTmpHelper = await fs.realpath(tmpHelper);
    expect(realTmpHelper.startsWith("/private/tmp/")).toBe(true);

    const root = path.join(scratch, "tmp-helper-project");
    await fs.mkdir(path.join(root, "figures"), { recursive: true });
    await fs.copyFile(sample, path.join(root, "figures", "sample.pdf"));
    const service = createPdfPreviewService({ root, helperPath: realTmpHelper, previewVersion: "tmp-helper-proof" });
    try {
      const result = await service.get("sample.pdf");
      expect(result.status).toBe("ok");
      if (result.status !== "ok") throw new Error(`Expected ok, got ${result.status}`);
      const pixels = await inspectPng("tmp-helper-matplotlib", result.png);
      expect(Math.max(pixels.width, pixels.height)).toBe(1536);
      expect(pixels.corners).toEqual([white, white, white, white]);
      expect(pixels.dark).toBeGreaterThan(100);
    } finally {
      service.shutdown();
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  }, 15_000);

  it.each(["baseline", "grey", "progressive"])("B.2: draws a normal 640×480 %s JPEG inside the jail", async (kind) => {
    const file = path.join(scratch, `${kind}.jpg`);
    await exec(utility, ["jpeg", file, kind], { timeout: 5000 });
    const jpeg = await fs.readFile(file);
    expect(jpeg.includes(Buffer.from([0xff, kind === "progressive" ? 0xc2 : 0xc0]))).toBe(true);
    const image = stream(`/Type /XObject /Subtype /Image /Width 640 /Height 480 /BitsPerComponent 8 /ColorSpace /Device${kind === "grey" ? "Gray" : "RGB"} /Filter /DCTDecode`, jpeg);
    const pdf = onePage("/MediaBox [0 0 640 480] /Resources << /XObject << /Im0 5 0 R >> >>", "q 640 0 0 480 0 0 cm /Im0 Do Q", image);
    const rendered = await timedRender(pdf);
    expect(rendered.code).toBe(0);
    expect((await inspectPng(kind, rendered.png)).dark).toBeGreaterThan(100);
  });

  it("B.3: renders dash300 in under 2 seconds with peak footprint under 64 MB", async () => {
    const rendered = await timedRender(makeDash300());
    expect(rendered.code).toBe(0);
    expect(rendered.ms).toBeLessThan(2000);
    expect(rendered.peak).toBeLessThan(64 * MB);
  });

  it("B.4: handles dct-sof (20000×20000 SOF0 behind 16×16 dict) in under 2 seconds and under 64 MB", async () => {
    const file = path.join(scratch, "small-grey.jpg");
    await exec(utility, ["jpeg", file, "grey", "16", "16"], { timeout: 5000 });
    const patched = patchJpegSof0(await fs.readFile(file), 20000, 20000);
    const image = stream("/Type /XObject /Subtype /Image /Width 16 /Height 16 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /DCTDecode", patched);
    const pdf = onePage("/MediaBox [0 0 100 100] /Resources << /XObject << /Im0 5 0 R >> >>", "q 100 0 0 100 0 0 cm /Im0 Do Q", image);
    const rendered = await timedRender(pdf);
    expect(rendered.ms).toBeLessThan(2000);
    expect(rendered.peak).toBeLessThan(64 * MB);
  });

  it("B.5: handles flate768-orphan in under 15 seconds with peak footprint under 64 MB", async () => {
    const pdf = await makeFlate768Orphan();
    const rendered = await timedRender(pdf);
    expect(rendered.ms).toBeLessThan(15_000);
    expect(rendered.peak).toBeLessThan(64 * MB);
  }, 30_000);

  it("B.6: stops path40m with exit 72 in under 5 seconds at peak footprint at most 450 MB", async () => {
    const pdf = await makePath40m();
    const rendered = await timedRender(pdf);
    expect(rendered.code).toBe(72);
    expect(rendered.ms).toBeLessThan(5000);
    expect(rendered.peak).toBeLessThanOrEqual(450 * MB);
  }, 30_000);

  it("B.7: stops forms24 with exit 73 between 12 and 13 seconds and runner fails permanently under 15 seconds", async () => {
    const pdf = makeForms24();
    const rendered = await timedRender(pdf);
    expect(rendered.code).toBe(73);
    expect(rendered.ms).toBeGreaterThanOrEqual(12_000);
    expect(rendered.ms).toBeLessThan(13_500);

    const root = path.join(scratch, "forms24-service");
    await fs.mkdir(path.join(root, "figures"), { recursive: true });
    await fs.writeFile(path.join(root, "figures", "forms24.pdf"), pdf);
    const service = createPdfPreviewService({ root, helperPath: helper, previewVersion: "mac-forms24" });
    try {
      const started = performance.now();
      const result = await service.get("forms24.pdf");
      expect(result.status).toBe("failed");
      if (result.status === "failed") expect(["timeout", "signal"]).toContain(result.reason);
      expect(performance.now() - started).toBeLessThan(15_000);
    } finally { service.shutdown(); }
  }, 45_000);

  it("B.8: exits 11 when the input is garbage", async () => {
    const rendered = await timedRender(garbagePdf);
    expect(rendered.code).toBe(11);
    expect(rendered.png).toHaveLength(0);
  });

  it.each([[90, 0], [180, 1], [270, 3]])("B.9: honours Rotate %s and the offset CropBox", async (rotation, expected) => {
    const pdf = onePage(`/MediaBox [0 0 300 200] /CropBox [35 45 235 145] /Rotate ${rotation}`, "1 0 0 rg 35 45 40 25 re f");
    const rendered = await timedRender(pdf);
    expect(rendered.code).toBe(0);
    const pixels = await inspectPng(`rotate-${rotation}`, rendered.png);
    expect([pixels.width, pixels.height]).toEqual(rotation === 180 ? [1536, 768] : [768, 1536]);
    const red = [255, 0, 0];
    expect(pixels.inside).toEqual([0, 1, 2, 3].map((corner) => corner === expected ? red : white));
  });

  it("B.10: the real profile denies outside reads, home listing, writes, connect, fork and exec", async () => {
    const probeDir = path.join(scratch, "jail-probe");
    await fs.mkdir(probeDir, { mode: 0o700 });
    const probe = path.join(probeDir, "probe");
    const source = path.join(scratch, "probe.c");
    const canary = path.join(scratch, "canary");
    const writing = path.join(scratch, "unexpected-write");
    await fs.writeFile(canary, "");
    await fs.writeFile(source, `
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

static void require_denied(int denied, const char *operation) {
    if (!denied || errno != EPERM) {
        fprintf(stderr, "%s was not denied with EPERM\\n", operation);
        _exit(1);
    }
}

int main(int argc, char **argv) {
    if (argc != 4) return 2;
    require_denied(open("/etc/passwd", O_RDONLY) == -1, "system file read");
    require_denied(open(argv[1], O_RDONLY) == -1, "outside read");
    require_denied(opendir(argv[2]) == NULL, "home listing");
    require_denied(open(argv[3], O_WRONLY | O_CREAT | O_EXCL, 0600) == -1, "write");
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return 3;
    struct sockaddr_in addr = { .sin_len = sizeof(addr), .sin_family = AF_INET, .sin_port = htons(1), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    require_denied(connect(sock, (const struct sockaddr *)&addr, sizeof(addr)) == -1, "connect");
    close(sock);
    pid_t child = fork();
    if (child == 0) _exit(1);
    if (child > 0) {
        waitpid(child, NULL, 0);
        return 4;
    }
    require_denied(child == -1, "fork");
    require_denied(execl("/usr/bin/false", "false", NULL) == -1, "exec");
    return 0;
}
`);
    await exec("/usr/bin/cc", [source, "-o", probe], { timeout: 15_000 });
    await expect(exec(SANDBOX, ["-p", pdfThumbJailProfile(probe), probe, canary, os.homedir(), writing], {
      cwd: "/", env: NO_ENV, timeout: 5000,
    })).resolves.toEqual({ stdout: "", stderr: "" });
  }, 30_000);

  it("B.11: expires at 12 seconds when stdin stays open", async () => {
    const started = performance.now();
    const child = spawn(SANDBOX, jailArgs(helper), { cwd: "/", env: NO_ENV, stdio: ["pipe", "ignore", "ignore"] });
    try {
      await expect(once(child, "close")).resolves.toEqual([73, null]);
      const elapsed = performance.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(12_000);
      expect(elapsed).toBeLessThan(13_000);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }, 30_000);

  it("B.11: does not leave a live helper after its parent is killed", async () => {
    const parent = spawn(process.execPath, ["-e", `
const { spawn } = require("node:child_process");
const child = spawn(process.argv[1], JSON.parse(process.argv[2]), { cwd: "/", env: JSON.parse(process.argv[3]), stdio: ["pipe", "ignore", "ignore"] });
child.once("spawn", () => process.stdout.write(String(child.pid) + "\\n"));
child.once("close", () => process.exit(0));
`, SANDBOX, JSON.stringify(jailArgs(helper)), JSON.stringify(NO_ENV)], { stdio: ["ignore", "pipe", "ignore"] });
    const ended = once(parent, "close");
    let pid = 0;
    const alive = () => {
      if (!pid) return false;
      try { process.kill(pid, 0); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; throw error; }
    };
    try {
      let line = "";
      for await (const chunk of parent.stdout) {
        line += chunk.toString();
        if (line.includes("\n")) {
          pid = Number(line.trim());
          break;
        }
      }
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
      expect(alive()).toBe(true);
      const limit = performance.now() + 13_000;
      expect(parent.kill("SIGKILL")).toBe(true);
      await ended;
      while (alive() && performance.now() < limit) await delay(20);
      expect(alive()).toBe(false);
    } finally {
      if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
      if (alive()) process.kill(pid, "SIGKILL");
      await ended;
    }
  }, 30_000);

  it("renders a real preview again after the selected cache is evicted", async () => {
    const root = path.join(scratch, "eviction-project");
    await fs.mkdir(path.join(root, "figures"), { recursive: true });
    await fs.writeFile(path.join(root, "figures", "plot.pdf"), onePage("/MediaBox [0 0 100 100]", "0 0 50 50 re f"));
    const storage = openStorage(workspace({ MANUSCRIPT_ROOT: root, MANUSCRIPT_CACHE_DIR: path.join(scratch, "eviction-cache") }));
    const service = createPdfPreviewService({ root: storage, helperPath: helper, previewVersion: "eviction-proof" });
    try {
      const preview = await service.get("plot.pdf");
      expect(preview.status).toBe("ok");
      if (preview.status !== "ok") throw new Error("No preview");
      const file = path.join(storage.cache.dir("figure-previews"), `${preview.etag}.png`);
      expect(isValidPreviewPng(await fs.readFile(file))).toBe(true);
      await fs.rm(storage.cacheDir, { recursive: true });
      await expect(service.get("plot.pdf")).resolves.toMatchObject({ status: "ok", etag: preview.etag });
      expect(isValidPreviewPng(await fs.readFile(file))).toBe(true);
    } finally { service.shutdown(); }
  });

  it("denies mach-lookup without stalling cold os_log_create or PDF renders", async () => {
    const probeDir = path.join(scratch, "mach-probe");
    await fs.mkdir(probeDir, { mode: 0o700 });
    const probe = path.join(probeDir, "probe");
    const source = path.join(scratch, "mach-probe.c");
    await fs.writeFile(source, `
#include <mach/mach.h>
#include <os/log.h>
#include <servers/bootstrap.h>
#include <stdio.h>

int main(void) {
    mach_port_t port = MACH_PORT_NULL;
    kern_return_t kr = bootstrap_look_up(bootstrap_port, "com.apple.logd", &port);
    if (kr == KERN_SUCCESS) {
        fprintf(stderr, "com.apple.logd lookup was unexpectedly allowed\\n");
        return 1;
    }
    os_log_t log = os_log_create("com.manuscript.probe", "sandbox");
    if (!log) return 2;
    return 0;
}
`);
    await exec("/usr/bin/cc", [source, "-o", probe], { timeout: 15_000 });
    const started = performance.now();
    await expect(exec(SANDBOX, ["-p", pdfThumbJailProfile(probe), probe], {
      cwd: "/", env: pdfThumbHelperEnv(), timeout: 3000,
    })).resolves.toEqual({ stdout: "", stderr: "" });
    expect(performance.now() - started).toBeLessThan(2000);

    const samplePdf = await fs.readFile(sample);
    for (const pdf of [SELF_TEST_PDF, samplePdf]) {
      const renderStart = performance.now();
      const run = exec(SANDBOX, jailArgs(helper), {
        encoding: "buffer", maxBuffer: PDF_PREVIEW_LIMITS.stdoutBytes, cwd: "/", env: pdfThumbHelperEnv(), timeout: 5000,
      });
      run.child.stdin?.on("error", () => {});
      run.child.stdin?.end(pdf);
      const { stdout } = await run;
      expect(isValidPreviewPng(stdout)).toBe(true);
      expect(performance.now() - renderStart).toBeLessThan(2000);
    }
  }, 30_000);

  it("renders sample-matplotlib.pdf reliably across 5 cold service starts", async () => {
    const samplePdf = await fs.readFile(sample);
    for (let i = 0; i < 5; i++) {
      const root = path.join(scratch, `cold-start-${i}`);
      await fs.mkdir(path.join(root, "figures"), { recursive: true });
      await fs.writeFile(path.join(root, "figures", "sample.pdf"), samplePdf);
      const service = createPdfPreviewService({ root, helperPath: helper, previewVersion: `cold-${i}` });
      try {
        const started = performance.now();
        const result = await service.get("sample.pdf");
        const elapsed = performance.now() - started;
        expect(result.status).toBe("ok");
        if (result.status === "ok") expect(isValidPreviewPng(result.png)).toBe(true);
        expect(elapsed).toBeLessThan(5_000);
      } finally {
        service.shutdown();
      }
    }
  }, 30_000);

  it("B.12: failing fixtures (path40m, forms24, garbage) give 422 twice with one spawn each", async () => {
    const root = path.join(scratch, "service");
    await fs.mkdir(path.join(root, "figures"), { recursive: true });
    const cases: Array<[string, Buffer, string]> = [
      ["garbage.pdf", garbagePdf, "unreadable"],
      ["path40m.pdf", await makePath40m(), "memory"],
      ["forms24.pdf", makeForms24(), "timeout"],
    ];
    for (const [name, bytes] of cases) await fs.writeFile(path.join(root, "figures", name), bytes);
    let spawns = 0;
    const service = createPdfPreviewService({
      root, helperPath: helper, previewVersion: "mac-proof",
      spawner: (...args) => { spawns++; return spawn(...args); },
    });
    const request = (name: string) => new Request(`http://localhost/api/figures/preview?path=${name}`, {
      headers: { host: "localhost", "sec-fetch-site": "same-origin" },
    });
    try {
      let expectedSpawns = 1;
      for (const [name] of cases) {
        expect((await serveFigurePreview(request(name), service)).status).toBe(422);
        expectedSpawns += 1;
        expect(spawns).toBe(expectedSpawns);
        expect((await serveFigurePreview(request(name), service)).status).toBe(422);
        expect(spawns).toBe(expectedSpawns);
      }
      const cache = path.join(root, ".manuscript", "figure-previews");
      const markers = (await fs.readdir(cache)).sort();
      expect(markers).toHaveLength(cases.length);
      for (const marker of markers) expect(marker).toMatch(/^[a-f0-9]{64}\.fail$/);
      const reasons = (await Promise.all(markers.map((marker) => fs.readFile(path.join(cache, marker), "utf8")))).sort();
      expect(reasons).toContain("memory");
      expect(reasons).toContain("unreadable");
      expect(reasons.some((reason) => reason === "timeout" || reason === "signal")).toBe(true);
    } finally { service.shutdown(); }
  }, 45_000);
});
