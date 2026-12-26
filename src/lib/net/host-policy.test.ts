import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { bibliographyScripts } from "@/lib/bibliography/import";
import { bundledReadPaperFile } from "@/lib/research/read-paper-path";
import { parseSourceRef } from "@/lib/research/refs";
import { canonicalHost, CHANNEL_ROLES, HOST_RULES, hostPolicy, libraryProxyConfigured, parseExtraHosts, parseLibraryIdpHosts, parseLibraryProxy, webAllowed, webHosts } from "./host-policy";

afterEach(() => vi.unstubAllEnvs());

const SCRIPTS = bundledReadPaperFile("scripts");
const MICROSOFT_SIGN_IN = ["login.microsoftonline.com", "aadcdn.msauth.net", "aadcdn.msftauth.net", "logincdn.msauth.net"];
const ALLOWED_PROBE = "import sys; sys.path.insert(0, sys.argv[1]); from fetch import allowed_host; print(*(allowed_host(h) for h in sys.argv[2:]))";
// -B, because -I ignores PYTHONDONTWRITEBYTECODE, and the import must leave no byte-code beside fetch.py.
const fetchAllows = (hosts: string[], scripts = SCRIPTS) =>
  execFileSync("python3", ["-I", "-B", "-c", ALLOWED_PROBE, scripts, ...hosts], { encoding: "utf8", env: { ...process.env, READ_PAPER_HOSTS: webHosts().join(",") } }).trim().split(" ");

it("imports fetch.py for the host probes without writing byte-code beside it", async () => {
  const scripts = await fs.mkdtemp(path.join(os.tmpdir(), "host-policy-fetch-"));
  try {
    await fs.copyFile(path.join(SCRIPTS, "fetch.py"), path.join(scripts, "fetch.py"));
    expect(fetchAllows(["arxiv.org"], scripts)).toEqual(["True"]);
    expect(await fs.readdir(scripts)).toEqual(["fetch.py"]);
  } finally {
    await fs.rm(scripts, { recursive: true, force: true });
  }
});

it("passes the derived fetch hosts to the author's bibliography process", async () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "example.edu");
  vi.stubEnv("READ_PAPER_HOSTS", "off-list.example");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "host-policy-"));
  try {
    const script = path.join(root, "environment.py");
    await fs.writeFile(script, "import os\nprint(os.environ['READ_PAPER_HOSTS'])\n");
    const { stdout } = await bibliographyScripts(root).run(script, []);
    expect(stdout.trim()).toBe(webHosts().join(","));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("derives fetch hosts, source pages and refusal help from the registry", () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", " Lab.Example.edu,doi.org ");
  const policy = hostPolicy();
  expect(CHANNEL_ROLES.fetch).toEqual(["read"]);
  expect(CHANNEL_ROLES["browser-agent"]).toEqual(["read"]);
  expect(new Set(HOST_RULES.map((rule) => rule.host)).size).toBe(HOST_RULES.length);
  for (const rule of HOST_RULES) {
    expect(rule.why.trim()).not.toBe("");
    if (rule.roles.some((role) => role !== "read")) continue;
    expect(rule.roles).toEqual(["read"]);
    expect(webAllowed(`https://api.${rule.host}/record`)).toBe(true);
    expect(policy.help("fetch")).toContain(rule.host);
  }
  expect(HOST_RULES.filter((rule) => rule.roles.some((role) => role !== "read")).map((rule) => [rule.host, rule.roles])).toEqual([
    ["login.microsoftonline.com", ["signIn"]], ["aadcdn.msauth.net", ["signIn"]], ["aadcdn.msftauth.net", ["signIn"]], ["logincdn.msauth.net", ["signIn"]],
  ]);
  expect(policy.libraryProxy).toBeNull();
  expect(policy.libraryIdpHosts).toEqual([]);
  expect(libraryProxyConfigured({})).toBe(false);
  for (const word of ["ezproxy", "proxy.library", "shibboleth", "microsoftonline", "msauth", "msftauth"]) expect(policy.help("fetch")).not.toContain(word);
  expect(webHosts()).toEqual([...policy.hostsFor("fetch"),
    "!login.microsoftonline.com", "!aadcdn.msauth.net", "!aadcdn.msftauth.net", "!logincdn.msauth.net"]);
  expect(webHosts().filter((host) => host === "doi.org")).toHaveLength(1);
  expect(webAllowed("https://data.crosscite.org/record")).toBe(true);
  expect(webAllowed("https://login.microsoftonline.com/")).toBe(false);
  expect(parseSourceRef("https://lab.example.edu/paper", webAllowed)).toHaveProperty("ok", true);
  expect(parseSourceRef("https://evil.example/paper", webAllowed)).toHaveProperty("ok", false);
  // @ts-expect-error The checker is required, so a new caller cannot fall back to the environment's policy by accident.
  expect(() => parseSourceRef("https://lab.example.edu/paper")).toThrow(TypeError);
  expect(policy.allowsUrl("https://evil.example/", "fetch")).toBeNull();
  expect(policy.help("fetch")).toContain("lab.example.edu");
});

it.each([
  "https://example.edu", "example.edu/paper", "example.edu:443", "user@example.edu", "*.example.edu",
  "example..edu", ".example.edu", "example.edu.", "example.edu,", ",example.edu", " ",
  "example.edu?query", "example.edu#fragment", "example\\.edu", "éxample.edu", "-example.edu", "example-.edu",
  "example\n.edu", "example\r.edu", "example\u2028.edu",
  "1", "0.1", "127.0.0.1", "10.0.0.1", "123.example.edu", "example.123",
  `${"a".repeat(64)}.edu`, `${("a".repeat(63) + ".").repeat(4)}edu`, "sign-in:", "sign-in:https://idp.example.edu", "sign-in:*.example.edu",
  "sign-in:sign-in:idp.example.edu", "signin:idp.example.edu", "sign-in: idp.example.edu", "sign-in:127.0.0.1", "read:example.edu",
  "localhost", "LOCALHOST", "printer.local", "app.localhost", "db.internal", "intranet",
])("refuses malformed extra hosts at the environment boundary: %s", (raw) => {
  expect(() => parseExtraHosts(raw)).toThrow("MANUSCRIPT_WEB_HOSTS");
  expect(() => hostPolicy({ MANUSCRIPT_WEB_HOSTS: raw })).toThrow("plain host names");
});

it.each(["data.medra.org", "japanlinkcenter.org", "doi.or.kr", "data-doi.airiti.com", "ra.publications.europa.eu"])("allows measured DOI registry redirects to %s", (host) => {
  expect(webAllowed(`https://${host}/record`)).toBe(true);
});

it.each([
  ["https://doi.org../x", false],
  ["https://doi.org.../x", false],
  ["https://doi.org./x", true],
  ["https://DOI.ORG:443/x?query=yes#part", true],
  ["http://doi.org:80/x", true],
  ["https://doi.org:80/x", true],
  ["http://doi.org:443/x", true],
  ["http://api.crossref.org:8080/record", false],
  ["https://doi.org:22/x", false],
  ["https://doi.org:0/x", false],
  ["https://doi.org:65536/x", false],
  ["https://doi.org/x%20y", true],
  ["https://doi.org/x@y", false],
  ["https://doi.org\\x", false],
  ["https://%64oi.org/x", false],
  ["https://doi.org.evil.example/x", false],
  ["https://evildoi.org/x", false],
  ["https://evil-who.int/x", false],
  ["https://xn--di-8ja.org/x", false],
  ["https://xn--di-8ja.doi.org/x", true],
])("applies the URL shape, port, dot-boundary and trailing-dot rules to %s", (url, expected) => {
  expect(webAllowed(url)).toBe(expected);
});

it("accepts plain extra hosts and keeps every URL-shape check", () => {
  expect(parseExtraHosts(undefined)).toEqual([]);
  expect(parseExtraHosts("")).toEqual([]);
  const policy = hostPolicy({ MANUSCRIPT_WEB_HOSTS: "example.edu" });
  for (const url of ["https://example.edu/paper", "http://sub.example.edu:80/paper", "https://EXAMPLE.EDU./paper"]) {
    expect(policy.allowsUrl(url, "fetch"), url).not.toBeNull();
  }
  for (const url of [undefined, "ftp://example.edu/", "https://user@example.edu/", "https://example.edu/?mail=a@b",
    "https://example.edu\\@evil.example/", "https://%65xample.edu/", "https://éxample.edu/", "https://example.edu.evil.example/",
    "https://example.edu:99999/", "http://sub.example.edu:8080/paper", "https://notexample.edu/", "https://example.edu/paper\n",
    "https://example.edu/space here"]) {
    expect(policy.allowsUrl(url, "fetch"), String(url)).toBeNull();
  }
});

it("parses opt-in MANUSCRIPT_LIBRARY_PROXY and MANUSCRIPT_LIBRARY_IDP and rejects malformed values", () => {
  expect(parseLibraryProxy(undefined)).toBeNull();
  expect(parseLibraryProxy("  ")).toBeNull();
  expect(parseLibraryProxy("Proxy.Library.Example")).toEqual({
    host: "proxy.library.example",
    loginPrefix: "https://proxy.library.example/login?url=",
  });
  expect(parseLibraryProxy("https://Proxy.Library.Example/login?url=")).toEqual({
    host: "proxy.library.example",
    loginPrefix: "https://proxy.library.example/login?url=",
  });
  expect(parseLibraryProxy("https://proxy.library.example/ezproxy?qurl=")).toEqual({
    host: "proxy.library.example",
    loginPrefix: "https://proxy.library.example/ezproxy?qurl=",
  });
  expect(parseLibraryProxy("https://proxy.library.example")).toEqual({
    host: "proxy.library.example",
    loginPrefix: "https://proxy.library.example/login?url=",
  });
  for (const bad of ["http://proxy.library.example/login?url=", "https://user@proxy.library.example/login?url=", "https://proxy.library.example:8443/login?url=", "https://proxy.library.example/login?url=https://a.test", "https://localhost/login?url=", "*.library.example", "127.0.0.1"]) {
    expect(() => parseLibraryProxy(bad), bad).toThrow("MANUSCRIPT_LIBRARY_PROXY");
  }
  expect(parseLibraryIdpHosts(undefined)).toEqual([]);
  expect(parseLibraryIdpHosts(" IdP.Univ.Example, sso.univ.example , idp.univ.example ")).toEqual(["idp.univ.example", "sso.univ.example"]);
  for (const bad of ["https://idp.univ.example", "idp.univ.example/sso", "localhost", "127.0.0.1", "*.univ.example"]) {
    expect(() => parseLibraryIdpHosts(bad), bad).toThrow("MANUSCRIPT_LIBRARY_IDP");
  }
  expect(libraryProxyConfigured({ MANUSCRIPT_LIBRARY_PROXY: "proxy.library.example" })).toBe(true);
  expect(libraryProxyConfigured({ MANUSCRIPT_LIBRARY_PROXY: "http://bad.example" })).toBe(false);
});

it("grants configured library hosts only to the library and author channels, and configured sign-in hosts only to the author channel", () => {
  const policy = hostPolicy({
    MANUSCRIPT_LIBRARY_PROXY: "proxy.library.example",
    MANUSCRIPT_LIBRARY_IDP: "idp.university.example",
    MANUSCRIPT_WEB_HOSTS: "university.example,library.example",
  });
  const channels = ["fetch", "browser-agent", "browser-library", "browser-author"] as const;
  const reach = (host: string) => channels.filter((channel) => policy.allowsHost(host, channel) !== null);
  expect(CHANNEL_ROLES).toEqual({ fetch: ["read"], "browser-agent": ["read"], "browser-library": ["read", "library"], "browser-author": ["read", "library", "signIn"] });
  expect(reach("proxy.library.example")).toEqual(["browser-library", "browser-author"]);
  expect(reach("www-thelancet-com.proxy.library.example")).toEqual(["browser-library", "browser-author"]);
  expect(reach("login.proxy.library.example")).toEqual(["browser-library", "browser-author"]);
  expect(reach("idp.university.example")).toEqual(["browser-author"]);
  expect(reach("IDP.University.example.")).toEqual(["browser-author"]);
  expect(reach("www.university.example")).toEqual(channels);
  expect(reach("www.thelancet.com")).toEqual(channels);
  for (const host of MICROSOFT_SIGN_IN) expect(reach(host), host).toEqual(["browser-author"]);
  for (const host of ["evil.idp.university.example", "idp.university.example.evil.example", "proxy.library.example.evil.example", "evilproxy.library.example",
    "evil.login.microsoftonline.com", "login.microsoftonline.com.evil.example", "microsoftonline.com", "evilaadcdn.msauth.net"]) {
    expect(reach(host), host).toEqual(host.endsWith(".university.example") || host.endsWith(".library.example") ? channels : []);
  }
  expect(policy.roleOf("idp.university.example")).toBe("signIn");
  expect(policy.roleOf("x.proxy.library.example")).toBe("library");
  expect(policy.roleOf("www.university.example")).toBe("read");
  expect(policy.roleOf("example.invalid")).toBeNull();
  expect(policy.allowsUrl("https://idp.university.example/idp/profile/SAML2/POST/SSO", "fetch")).toBeNull();
  expect(policy.allowsUrl("https://idp.university.example/idp/profile/SAML2/POST/SSO", "browser-author")).not.toBeNull();
  expect(policy.hostsFor("browser-library")).toContain("proxy.library.example");
  expect(policy.hostsFor("browser-library")).not.toContain("idp.university.example");
  expect(policy.hostsFor("browser-author")).toContain("idp.university.example");
});

it("writes a host in lower case without one trailing dot, keeps a second dot, and so never gives a host a role it lacks", () => {
  expect(["PROXY.Library.Example.", "doi.org", "doi.org.", "doi.org..", ".", ""].map(canonicalHost)).toEqual(["proxy.library.example", "doi.org", "doi.org", "doi.org..", ".", ""]);
  const policy = hostPolicy({ MANUSCRIPT_LIBRARY_PROXY: "proxy.library.example", MANUSCRIPT_LIBRARY_IDP: "idp.university.example" });
  for (const host of ["proxy.library.example.", "IDP.University.Example.", "x.proxy.library.example..", "doi.org..", "doi.org...", "."]) {
    expect(policy.roleOf(canonicalHost(host)), host).toBe(policy.roleOf(host));
  }
  expect(policy.roleOf(canonicalHost("x.proxy.library.example.."))).toBeNull();
});

it("adds a sign-in host only through the sign-in: prefix, exactly and never for its subdomains", () => {
  expect(parseExtraHosts(" Sign-In:IdP.Example.edu ,example.edu")).toEqual([
    { host: "idp.example.edu", roles: ["signIn"], why: "Additional sign-in host configured through MANUSCRIPT_WEB_HOSTS" },
    { host: "example.edu", roles: ["read"], why: "Additional read host configured through MANUSCRIPT_WEB_HOSTS" },
  ]);
  const policy = hostPolicy({ MANUSCRIPT_WEB_HOSTS: "sign-in:idp.example.edu,example.edu" });
  expect(policy.allowsHost("idp.example.edu", "browser-author")?.roles).toEqual(["signIn"]);
  for (const channel of ["fetch", "browser-agent", "browser-library"] as const) expect(policy.allowsHost("idp.example.edu", channel), channel).toBeNull();
  expect(policy.allowsHost("www.example.edu", "fetch")).not.toBeNull();
  expect(policy.roleOf("deeper.idp.example.edu")).toBe("read");
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "sign-in:idp.example.edu,example.edu");
  expect(webAllowed("https://idp.example.edu/")).toBe(false);
  expect(webHosts()).not.toContain("idp.example.edu");
});

it("makes the Microsoft institutional SSO hosts exact sign-in hosts, which only the author channel of a sign-in hand-over reaches", () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "");
  const policy = hostPolicy();
  const channels = ["fetch", "browser-agent", "browser-library", "browser-author"] as const;
  const reach = (host: string) => channels.filter((channel) => policy.allowsHost(host, channel) !== null);
  for (const host of MICROSOFT_SIGN_IN) {
    expect(HOST_RULES.find((rule) => rule.host === host)?.roles, host).toEqual(["signIn"]);
    for (const spelling of [host, host.toUpperCase(), `${host}.`]) expect(reach(spelling), spelling).toEqual(["browser-author"]);
    for (const other of [`x.${host}`, `${host}.evil.example`, `evil${host}`, host.slice(host.indexOf(".") + 1)]) {
      expect(policy.roleOf(other), other).toBeNull();
      expect(reach(other), other).toEqual([]);
    }
    expect(channels.filter((channel) => policy.allowsUrl(`https://${host}/common/login`, channel) !== null)).toEqual(["browser-author"]);
    expect(channels.filter((channel) => policy.hostsFor(channel).includes(host))).toEqual(["browser-author"]);
    expect(webAllowed(`https://${host}/`)).toBe(false);
    expect(policy.allowsUrl(`https://${host}/`, "fetch")).toBeNull();
  }
  expect(fetchAllows(MICROSOFT_SIGN_IN)).toEqual(MICROSOFT_SIGN_IN.map(() => "False"));
});

it.each([
  ["university.example", { MANUSCRIPT_LIBRARY_PROXY: "proxy.library.university.example", MANUSCRIPT_LIBRARY_IDP: "idp.university.example" },
    ["idp.university.example", "proxy.library.university.example", "fixture-test.proxy.library.university.example"], ["www.university.example"]],
  ["library.university.example", { MANUSCRIPT_LIBRARY_PROXY: "proxy.library.university.example" },
    ["proxy.library.university.example"], ["www.library.university.example"]],
  ["wiley.com,sign-in:login.wiley.com", {}, ["login.wiley.com"], ["onlinelibrary.wiley.com"]],
  ["microsoftonline.com,msauth.net,msftauth.net", {}, MICROSOFT_SIGN_IN, ["www.microsoftonline.com", "other.msauth.net", "other.msftauth.net"]],
])("keeps fetch.py to the role order when MANUSCRIPT_WEB_HOSTS=%s puts a read rule on a parent domain", (extra, libraryEnv, guarded, open) => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", extra);
  for (const [key, value] of Object.entries(libraryEnv)) vi.stubEnv(key, value);
  const policy = hostPolicy();
  const hosts = [...guarded, ...open];
  const want = [...guarded.map(() => false), ...open.map(() => true)];
  expect(hosts.map((host) => policy.allowsHost(host, "fetch") !== null)).toEqual(want);
  expect(fetchAllows(hosts)).toEqual(want.map((allowed) => (allowed ? "True" : "False")));
});

it("refuses an empty host list for the bibliography scripts, because fetch.py allows no host for it", () => {
  expect(() => bibliographyScripts("/repo", [])).toThrow("at least one host");
});
