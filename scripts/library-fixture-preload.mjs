import childProcess from "node:child_process";
import dns from "node:dns";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

// Loaded with NODE_OPTIONS="--import <this file>" into a verification instance's server only, never the author's:
// it resolves the fixture hosts to the fixture's public test address, dials that address on the local fixture,
// and lets the research Chrome trust only the fixture's key, so the library route and its hand-over run against library-fixture.mjs.
const config = JSON.parse(readFileSync(process.env.MANUSCRIPT_LIBRARY_FIXTURE ?? "", "utf8"));
const FIXTURE = "93.184.215.14";
const ours = (host) => typeof host === "string" && config.hosts.some((rule) => host === rule || host.endsWith(`.${rule}`));
const lookup = dns.promises.lookup;
dns.promises.lookup = (host, options) => ours(host)
  ? Promise.resolve(options?.all ? [{ address: FIXTURE, family: 4 }] : { address: FIXTURE, family: 4 })
  : lookup.call(dns.promises, host, options);
const connect = net.connect;
net.connect = net.createConnection = (...args) => {
  const [options] = args;
  if (options && typeof options === "object" && options.host === FIXTURE && Number(options.port) === 443) return connect({ ...options, host: "127.0.0.1", port: config.port });
  return connect(...args);
};
const spawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => Array.isArray(args) && args.includes("--remote-debugging-pipe")
  ? spawn(command, [`--ignore-certificate-errors-spki-list=${config.spki}`, ...args], options)
  : spawn(command, args, options);
syncBuiltinESMExports();
