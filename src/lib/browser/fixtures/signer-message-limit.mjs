import { once } from "node:events";
import { Socket } from "node:net";

const output = new Socket({ fd: 4, readable: false, writable: true });
const input = new Socket({ fd: 3, readable: true, writable: false });
const chunk = Buffer.alloc(65536, 65);
async function write(data) { if (!output.write(data)) await once(output, "drain"); }
let buffer = "";
for await (const bytes of input) {
  buffer += bytes;
  for (let end; (end = buffer.indexOf("\0")) >= 0;) {
    const { method, id, sessionId } = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (method === "Page.printToPDF") {
      const prefix = '{"result":{"data":"', suffix = '"},"sessionId":' + JSON.stringify(sessionId) + ',"id":' + id + '}';
      await write(prefix);
      const count = 145 * 1048576 - prefix.length - suffix.length;
      for (let n = 0; n < count; n += chunk.length) await write(chunk.subarray(0, Math.min(chunk.length, count - n)));
      await write(suffix + (id === 4 ? "" : " ") + "\0");
    } else {
      const result = { "Target.createBrowserContext": { browserContextId: "context" }, "Target.createTarget": { targetId: "target" },
        "Target.attachToTarget": { sessionId: "ssss" } }[method];
      await write(JSON.stringify({ id, result }) + "\0");
    }
  }
}
