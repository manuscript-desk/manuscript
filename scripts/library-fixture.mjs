import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { LIBRARY, researchFixture, SIGN_IN } from "./research-fixture.mjs";

// Serves the fixture library for a verification instance: node manuscript/scripts/library-fixture.mjs <scratch folder> <pdf>.
// It writes <scratch folder>/library-fixture.json for library-fixture-preload.mjs and answers its control port, where the
// test stands in for the author: POST /approve ends the fixture sign-in, POST /pick picks the PDF, POST /expire ends the sessions.
const [folder, pdfFile] = process.argv.slice(2);
if (!folder || !pdfFile) { console.error("usage: library-fixture.mjs <scratch folder> <pdf>"); process.exit(2); }
await fs.mkdir(folder, { recursive: true });
const pdf = await fs.readFile(pdfFile);
const fixture = await researchFixture(folder, { popups: false, pdfs: { paper: pdf, other: pdf } });
const control = http.createServer((req, res) => {
  const reply = (body) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method === "POST" && req.url === "/approve") return reply({ approved: fixture.approveSignIn() });
  if (req.method === "POST" && req.url === "/pick") return reply({ picked: fixture.pickPdf() });
  if (req.method === "POST" && req.url === "/expire") { fixture.expire("all"); return reply({ expired: true }); }
  if (req.method === "GET" && req.url === "/visits") return reply({ visits: fixture.library.map(({ method, host, path: where, signedIn, at }) => ({ method, host, path: where, signedIn, at })), waiting: fixture.waitingSignIns() });
  res.writeHead(404); res.end();
});
await new Promise((resolve) => control.listen(0, "127.0.0.1", resolve));
const config = { port: fixture.ports.tls, spki: fixture.options.certificateSpki, hosts: ["fixture.test", "second.test", SIGN_IN, LIBRARY], control: control.address().port, pid: process.pid };
await fs.writeFile(path.join(folder, "library-fixture.json"), JSON.stringify(config, null, 2));
console.log(`library fixture: pid ${process.pid}, TLS port ${config.port}, control port ${config.control}`);
const stop = async () => { control.close(); await fixture.close(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
