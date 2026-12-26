import { expect, it } from "vitest";
import { CLEAN_URL_SCRIPT, cleanPath, cleanUrlText, decodedPath } from "./url-text";

const paths: [string, string][] = [
  ["/journals/x;jsessionid=9F8E7D6C5B4A39281706F5E4D3C2B1A0/article/PIIS0140", "/journals/x/article/PIIS0140"],
  ["/journals/x%3Bjsessionid%3D9F8E/article", "/journals/x/article"],
  ["/(S(abc123def456))/default.aspx", "/default.aspx"],
  ["/app/(A(anon42)S(abc123)F(forms9))/page", "/app/page"],
  ["/sid=ABC123/article", "/article"],
  ["/a;sid=1/b;v=2/", "/a/b/"],
  ["/;jsessionid=X", "/"],
  ["/doi/10.1002/(SICI)1097-4636(199706)35:4<513::AID-JBM12>3.0.CO;2-B", "/doi/10.1002/(SICI)1097-4636(199706)35:4<513::AID-JBM12>3.0.CO"],
  ["/", "/"],
  ["/browse/article", "/browse/article"],
];
const texts: [string, string][] = [
  ["Cite https://h.org/x;jsessionid=S1/y?token=S2#f now.", "Cite https://h.org/x/y now."],
  ["(see /a/(S(S3))/b) and https://h.org/sid=S4", "(see /a/b) and https://h.org"],
  ["Keep f(x;a=1), 3/4, and/or https://doi.org/10.1000/xyz.", "Keep f(x;a=1), 3/4, and/or https://doi.org/10.1000/xyz."],
  ["Search https://h.org/search?q=eeg here", "Search https://h.org/search here"],
  ["Sid articlehttps://h.org/sid=S5/ahttps://h.org/p;jsessionid=S6", "Sid articlehttps://h.org/ahttps://h.org/p"],
  ["page two/browse/(S(ABCDEF123))/x and File x;jsessionid=S7 here, then /a?b=1/c;PHPSESSID=S8", "page two/browse/x and File x here, then /a"],
  ["Keep (F(x)), dy/dx=0 and p(x;a=1).", "Keep (F(x)), dy/dx=0 and p(x;a=1)."],
];

it("drops path parameters, cookieless-session segments and key=value segments, and keeps every other segment", () => {
  for (const [raw, clean] of paths) expect(cleanPath(raw), raw).toBe(clean);
  for (const [raw, clean] of texts) expect(cleanUrlText(raw), raw).toBe(clean);
});

it("gives the same result in the page's copy of the functions", () => {
  const page = new Function(`${CLEAN_URL_SCRIPT}; return { cleanPath, cleanUrlText };`)() as { cleanPath: typeof cleanPath; cleanUrlText: typeof cleanUrlText };
  for (const [raw] of paths) expect(page.cleanPath(raw), raw).toBe(cleanPath(raw));
  for (const [raw] of texts) expect(page.cleanUrlText(raw), raw).toBe(cleanUrlText(raw));
});

const escapes: [string, string][] = [
  ["/%6Cogout/%FF", "/logout/%FF"], ["/x/%FF/%61ccount", "/x/%FF/account"], ["/%6Cogout/x%zz", "/logout/x%zz"], ["/x/%FF%6Cogout", "/x/%FFlogout"],
  ["/%73ettings/%E2%82", "/settings/%E2%82"], ["/r%C3%A9sum%C3%A9/%FF", "/résumé/%FF"], ["/100%", "/100%"], ["/a%2Fb", "/a/b"],
];

it("decodes each run of escapes on its own, so one bad escape leaves the rest of the path decoded, in both copies", () => {
  const page = new Function(`${CLEAN_URL_SCRIPT}; return decodedPath;`)() as typeof decodedPath;
  for (const [raw, decoded] of escapes) {
    expect(decodedPath(raw), raw).toBe(decoded);
    expect(page(raw), raw).toBe(decoded);
  }
});
