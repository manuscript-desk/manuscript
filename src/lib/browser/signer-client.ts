import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { Socket } from "node:net";
import { PassThrough, Writable } from "node:stream";

import { BrowserRefusal } from "./refusal.ts";

const MAGIC = Buffer.from([77, 83, 66, 82, 2]);
const CHUNK = 65536;
const MAX_MESSAGE = 145 * 1_048_576;
export function contractDigest(): string {
  const source = new URL("../../../mac/Sources/ManuscriptSignerCore/contract.json", import.meta.url);
  const file = existsSync(source) ? source : path.join(/* turbopackIgnore: true */ process.cwd(), "mac/Sources/ManuscriptSignerCore/contract.json");
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
export type GrantKind = "libraryTab" | "libraryDownloads" | "libraryWindow";
export interface GrantCoordinator {
  acquire(kind: GrantKind, parent?: string, folder?: string): Promise<string>;
  revoke(grantId: string): Promise<void>;
  abandon(nodeCallId: number): Promise<void>;
}
const registry = Symbol.for("manuscript.signer.client");
type Control = Record<string, unknown>;
type ExitKind = "closed" | "crashed" | "killed" | "fault";
export type ProcessIdentity = { pid: number; lstart: string };

export class SignerError extends BrowserRefusal {
  readonly code: string;
  constructor(code: "SIGNER_GONE" | "SIGNER_OLD" | "SIGNER_REFUSED") {
    super(code === "SIGNER_OLD" ? "The research browser signer needs updating." :
      code === "SIGNER_GONE" ? "The research browser signer is unavailable." : "The signer refused the request.");
    this.code = code;
  }
}

export function signerGone(error: unknown): boolean {
  return error instanceof BrowserRefusal && "code" in error && error.code === "SIGNER_GONE";
}

function identity(reply: Control): ProcessIdentity {
  if (typeof reply.pid !== "number" || !Number.isSafeInteger(reply.pid) || reply.pid <= 0 ||
      typeof reply.lstart !== "string" || !reply.lstart) throw new SignerError("SIGNER_GONE");
  return { pid: reply.pid, lstart: reply.lstart };
}

class MessageLimit {
  size = 0;
  check(data: Buffer) {
    for (let start = 0; start < data.length;) {
      const end = data.indexOf(0, start);
      this.size += (end < 0 ? data.length : end) - start;
      if (this.size > MAX_MESSAGE) throw new SignerError("SIGNER_GONE");
      if (end < 0) return;
      this.size = 0;
      start = end + 1;
    }
  }
}

function frame(kind: number, generation: number, body: Buffer) {
  const data = Buffer.allocUnsafe(16 + body.length);
  data[0] = kind; data[1] = 2; data.writeUInt16BE(0, 2);
  data.writeBigUInt64BE(BigInt(generation), 4); data.writeUInt32BE(body.length, 12);
  body.copy(data, 16);
  return data;
}

type WriteDone = (error?: Error | null) => void;

class ChromeInput extends Writable {
  private readonly send: (chunk: Buffer) => Promise<void>;
  private readonly overflow: () => void;
  private readonly writes: Promise<void>[] = [];

  constructor(send: (chunk: Buffer) => Promise<void>, overflow: () => void) {
    super({ highWaterMark: CHUNK });
    this.send = send;
    this.overflow = overflow;
    this.on("error", overflow);
  }

  override _write(data: Buffer, _encoding: BufferEncoding, done: WriteDone) {
    void (this.writes.shift() ?? this.send(data)).then(() => done(), done);
  }

  override write(data: string | Uint8Array, encoding?: BufferEncoding | WriteDone, done?: WriteDone): boolean {
    const enc = typeof encoding === "string" ? encoding : "utf8";
    const callback = typeof encoding === "function" ? encoding : done;
    const size = typeof data === "string" ? Buffer.byteLength(data, enc) : data.byteLength;
    if (size > MAX_MESSAGE + 1 || (this.writableLength > 0 && this.writableLength + size > 1_048_576)) {
      const error = new SignerError("SIGNER_GONE");
      this.overflow();
      callback?.(error);
      return false;
    }
    if (this.writableEnded || this.destroyed) return super.write(data, enc, callback);
    const chunk = typeof data === "string" ? Buffer.from(data, enc) : Buffer.from(data.buffer, data.byteOffset, size);
    // Reserve the wire order now, even when Writable buffers this chunk behind an earlier write.
    const written = this.send(chunk);
    this.writes.push(written);
    return super.write(chunk, callback);
  }
}

export class SignerGeneration implements GrantCoordinator {
  readonly finished = Promise.withResolvers<ExitKind>();
  readonly output = new PassThrough({ highWaterMark: CHUNK });
  readonly input: ChromeInput;
  private readonly incoming = new MessageLimit();
  private readonly outgoing = new MessageLimit();
  private queue: Promise<void> = Promise.resolve();
  private ended = false;
  private completed = false;
  get settled() { return this.completed; }
  readonly client: SignerClient;
  readonly generation: number;
  constructor(client: SignerClient, generation: number) {
    this.client = client;
    this.generation = generation;
    this.finished.promise.catch(() => {});
    this.input = new ChromeInput((data) => this.enqueue(async () => {
      for (let i = 0; i < data.length; i += CHUNK) {
        if (this.completed) return;
        const part = data.subarray(i, i + CHUNK);
        this.outgoing.check(part);
        await client.write(frame(2, generation, part));
      }
    }), () => client.disconnect());
  }
  async receive(body: Buffer) {
    this.incoming.check(body);
    if (!this.ended && !this.output.write(body)) await once(this.output, "drain");
  }
  finish(how: ExitKind | SignerError) {
    if (this.completed) return;
    this.completed = true;
    this.ended = true;
    this.output.resume();
    this.output.end();
    this.input.destroy();
    if (how instanceof Error) this.finished.reject(how); else this.finished.resolve(how);
  }
  private request(op: string, reply: string, fields?: Control) {
    return this.client.request(this.generation, op, reply, fields);
  }
  private enqueue<T>(action: () => Promise<T>, after = this.queue): Promise<T> {
    const result = after.then(action);
    this.queue = result.then(() => {}, () => {});
    return result;
  }
  async acquire(kind: GrantKind, parent?: string, folder?: string) {
    if (this.ended || this.completed) throw new SignerError("SIGNER_REFUSED");
    const { grantId } = await this.enqueue(() => {
      if (this.ended || this.completed) throw new SignerError("SIGNER_REFUSED");
      return this.request("acquire", "acquired", { kind, parent, folder });
    });
    if (typeof grantId !== "string" || !grantId.length) throw new SignerError("SIGNER_GONE");
    return grantId;
  }
  async revoke(grantId: string) {
    const drained = Promise.race([this.queue, this.finished.promise]).then(() => {}, () => {});
    await this.enqueue(() => this.request("revoke", "revoked", { grantId }), drained);
  }
  async abandon(nodeCallId: number) {
    if (this.ended || this.completed) return;
    await this.enqueue(async () => {
      if (!this.ended && !this.completed) await this.request("abandon", "abandoned", { nodeCallId });
    });
  }
  async prepare(profile: string, proxyPort: number) { return identity(await this.request("prepare", "prepared", { profile, proxyPort })); }
  async registerWatch(watcher: ProcessIdentity) { await this.request("registerWatch", "watchRegistered", watcher); }
  async activate() { return identity(await this.request("activate", "started")); }
  async endPipe() {
    this.ended = true;
    this.output.resume();
    if (!this.input.destroyed && !this.input.writableFinished) {
      const controller = new AbortController();
      const flushed = once(this.input, "finish", { signal: controller.signal });
      void flushed.catch(() => {});
      this.input.end();
      const timeout = setTimeout(() => this.client.disconnect(), 10_000);
      try { await Promise.race([flushed, this.finished.promise]); } finally { clearTimeout(timeout); controller.abort(); }
    }
    await this.request("endPipe", "pipeEnded");
  }
  async release() { await this.request("release", "released"); }
}

type Pending = { generation: number; op: string; resolve: (value: Control) => void; reject: (reason: Error) => void };

export class SignerClient {
  readonly socket: Socket;
  quarantineBase?: string;
  private readonly digest = contractDigest();
  private failure?: SignerError;
  private rid = 0;
  private lastGeneration = 0;
  private active?: SignerGeneration;
  private readonly pending = new Map<number, Pending>();
  private readonly hello: Promise<Control>;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on("error", () => this.disconnect());
    socket.once("close", () => this.disconnect());
    void this.listen().catch((error: unknown) => this.disconnect(error instanceof SignerError ? error : undefined));
    socket.write(MAGIC);
    this.hello = this.request(0, "hello", "helloAck", { contractDigest: this.digest });
    this.hello.catch(() => {});
  }
  disconnect(error = new SignerError("SIGNER_GONE")) {
    if (this.failure) return;
    this.failure = error;
    this.socket.destroy();
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
    this.active?.finish(error);
  }
  async write(data: Buffer) {
    if (this.failure) throw this.failure;
    if (this.socket.destroyed || this.socket.writableLength > 1024 * 1024) {
      this.disconnect();
      throw this.failure;
    }
    if (!this.socket.write(data)) {
      await new Promise<void>((resolve, reject) => {
        const clean = () => { this.socket.off("close", gone); this.socket.off("drain", drained); };
        const drained = () => { clean(); resolve(); };
        const gone = () => { clean(); reject(this.failure ?? new SignerError("SIGNER_GONE")); };
        this.socket.once("drain", drained).once("close", gone);
      });
    }
  }
  async request(generation: number, op: string, expected: string, fields: Control = {}): Promise<Control> {
    if (this.failure) throw this.failure;
    const rid = ++this.rid;
    const body = Buffer.from(JSON.stringify({ ...fields, op, rid }));
    if (body.length > 8192 || this.pending.size >= 32 || !Number.isSafeInteger(rid)) throw new SignerError("SIGNER_REFUSED");
    const { promise, resolve, reject } = Promise.withResolvers<Control>();
    this.pending.set(rid, { generation, op: expected, resolve, reject });
    const timer = setTimeout(() => this.disconnect(), 35_000);
    void this.write(frame(1, generation, body)).catch(() => this.disconnect());
    try { return await promise; } finally { clearTimeout(timer); }
  }
  async ready() { await this.hello; if (this.failure) throw this.failure; }
  async reserve() {
    await this.ready();
    await this.request(0, "reserve", "reserved");
    return this.active!;
  }
  private async listen() {
    let buffer: Buffer = Buffer.alloc(5), have = 0;
    let stage: "magic" | "header" | "body" = "magic";
    let kind = 0, generation = 0;
    for await (const chunk of this.socket as AsyncIterable<Buffer>) {
      for (let i = 0; i < chunk.length;) {
        const n = chunk.copy(buffer, have, i, i + buffer.length - have);
        have += n; i += n;
        if (have < buffer.length) break;
        have = 0;
        if (stage === "magic") {
          if (!buffer.subarray(0, 4).equals(MAGIC.subarray(0, 4))) throw new SignerError("SIGNER_GONE");
          if (buffer[4] !== MAGIC[4]) throw new SignerError("SIGNER_OLD");
        } else if (stage === "header") {
          if (buffer[1] !== 2) throw new SignerError("SIGNER_OLD");
          kind = buffer[0]; generation = Number(buffer.readBigUInt64BE(4));
          const length = buffer.readUInt32BE(12);
          if (!Number.isSafeInteger(generation) || buffer.readUInt16BE(2) || (kind !== 1 && kind !== 2) ||
              !length || length > (kind === 1 ? 8192 : CHUNK)) throw new SignerError("SIGNER_GONE");
          buffer = Buffer.allocUnsafe(length); stage = "body"; continue;
        } else if (kind === 1) {
          const reply = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer)) as Control;
          this.control(generation, reply);
        } else if (generation === this.active?.generation) {
          await this.active.receive(buffer);
        } else if (!generation || generation > this.lastGeneration) throw new SignerError("SIGNER_GONE");
        buffer = Buffer.allocUnsafe(16); stage = "header";
      }
    }
    this.disconnect();
  }
  private control(gen: number, reply: Control) {
    if (reply.op === "refused" && reply.code === "SIGNER_OLD") throw new SignerError("SIGNER_OLD");
    if (reply.op === "finished" && reply.rid === undefined) {
      if (gen === 0) throw new SignerError("SIGNER_GONE");
      if (gen < this.lastGeneration) return;
      if (gen !== this.active?.generation || !["closed", "crashed", "killed", "fault"].includes(String(reply.exitKind))) throw new SignerError("SIGNER_GONE");
      this.active.finish(reply.exitKind as ExitKind);
      return;
    }
    const rid = reply.rid;
    const pending = typeof rid === "number" && this.pending.get(rid);
    if (!pending || typeof rid !== "number") throw new SignerError("SIGNER_GONE");
    if (reply.op === "reserved" && pending.op === "reserved") {
      if (this.active || gen <= this.lastGeneration || reply.generation !== gen) throw new SignerError("SIGNER_GONE");
      this.lastGeneration = gen;
      this.active = new SignerGeneration(this, gen);
    } else if (pending.generation !== gen) throw new SignerError("SIGNER_GONE");
    if (pending.op === "helloAck") {
      if (reply.op !== "helloAck" || reply.contractDigest !== this.digest) throw new SignerError("SIGNER_OLD");
      if (typeof reply.quarantineBase !== "string" || !reply.quarantineBase.startsWith("/") || !reply.quarantineBase.endsWith("/q")) throw new SignerError("SIGNER_GONE");
      this.quarantineBase = reply.quarantineBase;
    }
    if (reply.op === "refused") pending.reject(new SignerError("SIGNER_REFUSED"));
    else {
      if (reply.op !== pending.op) throw new SignerError("SIGNER_GONE");
      if (reply.op === "released") this.active = undefined;
      pending.resolve(reply);
    }
    this.pending.delete(rid);
  }
}

export function adoptSignerFd(fd: number): SignerClient {
  if (fd !== 4 || adoptedSigner()) throw new SignerError("SIGNER_GONE");
  const client = new SignerClient(new Socket({ fd, readable: true, writable: true }));
  Reflect.set(globalThis, registry, client);
  return client;
}
export function adoptedSigner(): SignerClient | undefined { return Reflect.get(globalThis, registry); }
