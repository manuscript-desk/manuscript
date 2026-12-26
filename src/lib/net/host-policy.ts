export type HostRole = "read" | "library" | "signIn";
export type Channel = "fetch" | "browser-agent" | "browser-library" | "browser-author";

export interface HostRule {
  readonly host: string;
  readonly roles: readonly HostRole[];
  readonly why: string;
}

export interface LibraryProxyConfig {
  readonly host: string;
  readonly loginPrefix: string;
}

// The library channel serves only the one library route call, and the author channel only a sign-in hand-over that the engine opened.
export const CHANNEL_ROLES: Readonly<Record<Channel, readonly HostRole[]>> = {
  fetch: ["read"], "browser-agent": ["read"], "browser-library": ["read", "library"], "browser-author": ["read", "library", "signIn"],
};

export const HOST_RULES = [
  { host: "doi.org", roles: ["read"], why: "DOI resolution and registry records" },
  { host: "arxiv.org", roles: ["read"], why: "Preprints and their open PDFs" },
  { host: "crossref.org", roles: ["read"], why: "Scholarly API for DOI records and search" },
  { host: "data.crosscite.org", roles: ["read"], why: "doi.org sends DataCite DOIs, including arXiv, to data.crosscite.org for records; no other crosscite.org host is needed (measured 2026-11-26)" },
  { host: "data.medra.org", roles: ["read"], why: "doi.org sends mEDRA DOI records to data.medra.org; no other medra.org host is needed (measured 2026-11-26)" },
  { host: "japanlinkcenter.org", roles: ["read"], why: "doi.org sends JaLC DOI records to japanlinkcenter.org (measured 2026-11-26)" },
  { host: "doi.or.kr", roles: ["read"], why: "doi.org sends KISTI DOI records to doi.or.kr (measured 2026-11-26)" },
  { host: "data-doi.airiti.com", roles: ["read"], why: "doi.org sends Airiti DOI records to data-doi.airiti.com (measured 2026-11-26)" },
  { host: "ra.publications.europa.eu", roles: ["read"], why: "doi.org sends EU Publications Office DOI records to ra.publications.europa.eu (measured 2026-11-26)" },
  { host: "openalex.org", roles: ["read"], why: "Scholarly API for search and open-access locations" },
  { host: "semanticscholar.org", roles: ["read"], why: "Scholarly search and paper records" },
  { host: "ncbi.nlm.nih.gov", roles: ["read"], why: "Official biomedical records and open papers" },
  { host: "europepmc.org", roles: ["read"], why: "Biomedical search and open papers" },
  { host: "ebi.ac.uk", roles: ["read"], why: "Europe PMC scholarly API" },
  { host: "biorxiv.org", roles: ["read"], why: "Biology preprint server" },
  { host: "medrxiv.org", roles: ["read"], why: "Medical preprint server" },
  { host: "unpaywall.org", roles: ["read"], why: "Scholarly API for open-access locations" },
  { host: "core.ac.uk", roles: ["read"], why: "Open research repository and scholarly API" },
  { host: "scholar.archive.org", roles: ["read"], why: "Archived scholarly papers" },
  { host: "ieee.org", roles: ["read"], why: "Engineering publisher" },
  { host: "springer.com", roles: ["read"], why: "Scholarly publisher" },
  { host: "nature.com", roles: ["read"], why: "Scientific publisher" },
  { host: "sciencedirect.com", roles: ["read"], why: "Elsevier journal platform" },
  { host: "elsevier.com", roles: ["read"], why: "Scholarly publisher" },
  { host: "wiley.com", roles: ["read"], why: "Scholarly publisher" },
  { host: "frontiersin.org", roles: ["read"], why: "Open-access publisher" },
  { host: "mdpi.com", roles: ["read"], why: "Open-access publisher" },
  { host: "plos.org", roles: ["read"], why: "Open-access publisher" },
  { host: "iop.org", roles: ["read"], why: "Physics publisher and professional body" },
  { host: "oup.com", roles: ["read"], why: "Oxford University Press journals" },
  { host: "tandfonline.com", roles: ["read"], why: "Taylor and Francis journal platform" },
  { host: "sagepub.com", roles: ["read"], why: "Scholarly publisher" },
  { host: "acm.org", roles: ["read"], why: "Computing publisher and professional body" },
  { host: "cell.com", roles: ["read"], why: "Life sciences publisher" },
  { host: "thelancet.com", roles: ["read"], why: "Medical publisher" },
  { host: "bmj.com", roles: ["read"], why: "Medical publisher" },
  { host: "jamanetwork.com", roles: ["read"], why: "Medical publisher" },
  { host: "nejm.org", roles: ["read"], why: "Medical publisher" },
  { host: "who.int", roles: ["read"], why: "Official World Health Organization publications" },
  { host: "ti.com", roles: ["read"], why: "Official Texas Instruments technical documentation" },
  { host: "analog.com", roles: ["read"], why: "Official Analog Devices technical documentation" },
  { host: "login.microsoftonline.com", roles: ["signIn"], why: "Microsoft institutional SSO sign-in page" },
  { host: "aadcdn.msauth.net", roles: ["signIn"], why: "Microsoft institutional SSO sign-in asset host" },
  { host: "aadcdn.msftauth.net", roles: ["signIn"], why: "Microsoft institutional SSO sign-in asset host" },
  { host: "logincdn.msauth.net", roles: ["signIn"], why: "Microsoft institutional SSO sign-in asset host" },
] as const satisfies readonly HostRule[];

export class HostPolicyError extends Error {}

const SIGN_IN_PREFIX = "sign-in:";

// fetch.py refuses these names before DNS, so the guard and the research client must not allow them either.
export function isLocalName(host: string): boolean {
  return /(?:^|\.)(?:localhost|local|internal)$/.test(host.toLowerCase().replace(/\.$/, ""));
}

function isValidPublicHost(host: string): boolean {
  const labels = host.split(".");
  return host.length <= 253 && labels.length >= 2 && !isLocalName(host) &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) && !/^\d+$/.test(label));
}

export function parseExtraHosts(raw: string | undefined): HostRule[] {
  if (raw === undefined || raw === "") return [];
  return raw.split(",").map((entry) => {
    const trimmed = entry.trim().toLowerCase();
    const signIn = trimmed.startsWith(SIGN_IN_PREFIX);
    const host = signIn ? trimmed.slice(SIGN_IN_PREFIX.length) : trimmed;
    if (!isValidPublicHost(host)) {
      throw new HostPolicyError(`MANUSCRIPT_WEB_HOSTS contains an invalid value ${JSON.stringify(entry)}. Use comma-separated plain host names of at least two labels, each optionally prefixed with "sign-in:", with no IP address, all-digit label, scheme, path, port, credentials, wildcard, empty label or local name such as localhost, .local, .localhost or .internal.`);
    }
    return signIn
      ? { host, roles: ["signIn"], why: "Additional sign-in host configured through MANUSCRIPT_WEB_HOSTS" }
      : { host, roles: ["read"], why: "Additional read host configured through MANUSCRIPT_WEB_HOSTS" };
  });
}

export function parseLibraryProxy(raw: string | undefined): LibraryProxyConfig | null {
  if (raw === undefined || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.includes("\\") || trimmed.includes("@") || /[\s\x00-\x1f\x7f]/.test(trimmed)) {
      throw new HostPolicyError(`MANUSCRIPT_LIBRARY_PROXY contains an invalid URL ${JSON.stringify(raw)}. Use a plain public host name (e.g. proxy.library.example) or an https EZproxy login URL (e.g. https://proxy.library.example/login?url=).`);
    }
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new HostPolicyError(`MANUSCRIPT_LIBRARY_PROXY contains an invalid URL ${JSON.stringify(raw)}. Use a plain public host name (e.g. proxy.library.example) or an https EZproxy login URL (e.g. https://proxy.library.example/login?url=).`);
    }
    const host = canonicalHost(parsed.hostname);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port !== "" && parsed.port !== "443") || parsed.hash || !isValidPublicHost(host)) {
      throw new HostPolicyError(`MANUSCRIPT_LIBRARY_PROXY contains an invalid URL ${JSON.stringify(raw)}. Use an https URL on a plain public host with no credentials, fragment or custom port.`);
    }
    if (parsed.search && !parsed.search.endsWith("=")) {
      throw new HostPolicyError(`MANUSCRIPT_LIBRARY_PROXY query string must end with a target parameter such as "?url=" (got ${JSON.stringify(raw)}).`);
    }
    const pathPart = parsed.pathname === "/" && !parsed.search ? "/login" : parsed.pathname;
    const queryPart = parsed.search || "?url=";
    return { host, loginPrefix: `https://${host}${pathPart}${queryPart}` };
  }
  const host = trimmed.toLowerCase();
  if (!isValidPublicHost(host)) {
    throw new HostPolicyError(`MANUSCRIPT_LIBRARY_PROXY contains an invalid value ${JSON.stringify(raw)}. Use a plain public host name (e.g. proxy.library.example) or an https EZproxy login URL (e.g. https://proxy.library.example/login?url=).`);
  }
  return { host, loginPrefix: `https://${host}/login?url=` };
}

export function parseLibraryIdpHosts(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === "") return [];
  const hosts = raw.split(",").map((entry) => {
    const host = entry.trim().toLowerCase();
    if (!isValidPublicHost(host)) {
      throw new HostPolicyError(`MANUSCRIPT_LIBRARY_IDP contains an invalid value ${JSON.stringify(entry)}. Use comma-separated plain public host names of at least two labels, with no scheme, path, port, credentials, wildcard, IP address or local name.`);
    }
    return host;
  });
  return [...new Set(hosts)];
}

export function libraryProxyConfig(env: Record<string, string | undefined> = process.env): LibraryProxyConfig | null {
  return parseLibraryProxy(env.MANUSCRIPT_LIBRARY_PROXY);
}

export function libraryProxyConfigured(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return parseLibraryProxy(env.MANUSCRIPT_LIBRARY_PROXY) !== null;
  } catch (error) {
    if (error instanceof HostPolicyError) return false;
    throw error;
  }
}

// A host in any case, and with one trailing dot, is the same host, and the URL parser keeps that dot, so a host is compared with a rule's host only in this form.
// A second trailing dot stays, so such a name matches no rule.
export function canonicalHost(host: string): string {
  const lower = host.toLowerCase();
  return /[^.]\.$/.test(lower) ? lower.slice(0, -1) : lower;
}

// A sign-in host matches only itself; every other rule also covers its subdomains.
function matches(rule: HostRule, host: string): boolean {
  return host === rule.host || (!rule.roles.includes("signIn") && host.endsWith(`.${rule.host}`));
}
// The most guarded role a host has decides which channels reach it, so a read rule for a parent domain never opens a sign-in or library host.
const PRECEDENCE: readonly HostRole[] = ["signIn", "library", "read"];

export function throwIfExtraHostsInvalid(env: Record<string, string | undefined> = process.env): void {
  parseExtraHosts(env.MANUSCRIPT_WEB_HOSTS);
  parseLibraryProxy(env.MANUSCRIPT_LIBRARY_PROXY);
  parseLibraryIdpHosts(env.MANUSCRIPT_LIBRARY_IDP);
}

// Python's urlsplit and the WHATWG URL parser disagree on backslashes, "@", percent escapes and non-ASCII hosts,
// so a link passes only when its raw authority is plain and both readings name the same host.
const PLAIN_LINK = /^(https?):\/\/([a-z0-9.-]+)(?::\d{1,5})?(?=[/?#]|$)[\x21-\x7e]*$/i;

export function hostPolicy(env: Record<string, string | undefined> = process.env) {
  const libraryProxy = parseLibraryProxy(env.MANUSCRIPT_LIBRARY_PROXY);
  const libraryIdpHosts = parseLibraryIdpHosts(env.MANUSCRIPT_LIBRARY_IDP);
  const libraryRules: HostRule[] = [
    ...(libraryProxy ? [{ host: libraryProxy.host, roles: ["library"] as const, why: "Institutional library proxy configured through MANUSCRIPT_LIBRARY_PROXY" }] : []),
    ...libraryIdpHosts.map((host) => ({ host, roles: ["signIn"] as const, why: "Institutional sign-in host configured through MANUSCRIPT_LIBRARY_IDP" })),
  ];
  const rules: readonly HostRule[] = [...HOST_RULES, ...libraryRules, ...parseExtraHosts(env.MANUSCRIPT_WEB_HOSTS)];
  const classify = (host: string): { role: HostRole; rule: HostRule } | null => {
    const normalised = canonicalHost(host);
    if (normalised === "" || normalised.endsWith(".")) return null;
    const found = rules.filter((rule) => matches(rule, normalised));
    for (const role of PRECEDENCE) {
      const rule = found.find((candidate) => candidate.roles.includes(role));
      if (rule) return { role, rule };
    }
    return null;
  };
  const roleOf = (host: string): HostRole | null => classify(host)?.role ?? null;
  const allowsHost = (host: string, channel: Channel): HostRule | null => {
    const hit = classify(host);
    return hit && CHANNEL_ROLES[channel].includes(hit.role) ? hit.rule : null;
  };
  const hostsFor = (channel: Channel): string[] => [...new Set(rules.filter((rule) =>
    rule.roles.some((role) => CHANNEL_ROLES[channel].includes(role))).map((rule) => rule.host))];
  // fetch.py and bib.py match hosts by suffix and know no roles, so a host with a role the fetch channel lacks goes to them as a "!" entry,
  // which refuses it and its subdomains even under an allowed parent; that may refuse more than this policy, never less.
  const readPaperHosts = (): string[] => [...hostsFor("fetch"), ...new Set(rules.filter((rule) =>
    rule.roles.some((role) => !CHANNEL_ROLES.fetch.includes(role))).map((rule) => `!${rule.host}`))];
  const allowsUrl = (raw: unknown, channel: Channel): URL | null => {
    if (typeof raw !== "string" || raw.includes("\\") || raw.includes("@")) return null;
    const plain = PLAIN_LINK.exec(raw);
    if (!plain) return null;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    if (url.port !== "" && url.port !== "80" && url.port !== "443") return null;
    const host = url.hostname.toLowerCase();
    if (host !== plain[2].toLowerCase()) return null;
    return allowsHost(host, channel) ? url : null;
  };
  return {
    rules, libraryProxy, libraryIdpHosts, roleOf, allowsHost, allowsUrl, hostsFor, readPaperHosts,
    help: (channel: Channel) => "Web fetches go only to scholarly sources: " + hostsFor(channel).join(", ") +
      ". Ask the author to add a host to MANUSCRIPT_WEB_HOSTS if a source lives elsewhere.",
  };
}

// The READ_PAPER_HOSTS list: the fetch hosts, then a "!" entry for each sign-in and library host.
export function webHosts(): string[] { return hostPolicy().readPaperHosts(); }

// A malformed MANUSCRIPT_WEB_HOSTS refuses web access, not the run: the guard denies with the error, and fetch.py allows no host for an empty list.
export function scriptHosts(): string {
  try {
    return webHosts().join(",");
  } catch (error) {
    if (error instanceof HostPolicyError) return "";
    throw error;
  }
}
export function webAllowed(raw: unknown): boolean { return hostPolicy().allowsUrl(raw, "fetch") !== null; }
