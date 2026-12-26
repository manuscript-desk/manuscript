// A session id can ride in a URL path without a query string: a ;jsessionid=… path parameter, an ASP.NET cookieless (S(…)) segment, or a sid=… segment.
const PATH_PARAMETER = /(?:;|%3b)[\s\S]*$/i;
const COOKIELESS_SEGMENT = /^\((?:[a-z]\([^()]*\))+\)$/i;
const KEY_VALUE = /=|%3d/i;
// Text can run a link's words into the next address, so an address starts anywhere and ends at the next one.
const URL_TEXT = /https?:\/\/(?:(?!https?:\/\/)[^\s<>"'`])+/giu;
const PATH_TEXT = /(?<![^\s([{"'“‘])\/[^\s<>"'`]+/gu;
const QUERY_TAIL = /[?#][\s\S]*$/;
// A named session parameter or an ASP.NET session segment is removed wherever it sits, even inside run-together words.
const SESSION_TEXT = /[;/?&](?:jsessionid|phpsessid|aspsessionid[a-z]*|session[_-]?id|sid|cfid|cftoken)=[^\s/?#&;<>"'`]*|\/?\((?:[A-Z]\([\w-]{6,}\))+\)/giu;

// Drops every path parameter, every cookieless-session segment and every key=value segment; the rest of the path stays as it was.
export function cleanPath(path: string): string {
  const kept = path.split("/").flatMap((segment) => {
    const bare = segment.replace(PATH_PARAMETER, "");
    return (bare === "" && segment !== "") || COOKIELESS_SEGMENT.test(bare) || KEY_VALUE.test(bare) ? [] : [bare];
  });
  return kept.join("/") || "/";
}

// Each run of escapes is decoded on its own, so one escape that is not valid UTF-8, such as %FF, or not an escape, such as %zz, leaves every other escape decoded.
// In a run that is not valid UTF-8, each escape of an ASCII character is still decoded, so %FF%6Cogout reads as %FFlogout.
const ESCAPE_RUN = /(?:%[\da-f]{2})+/gi;
const ASCII_ESCAPE = /%[0-7][\da-f]/gi;
const decodedRun = (run: string) => { try { return decodeURIComponent(run); } catch { return run.replace(ASCII_ESCAPE, (escape) => String.fromCharCode(Number.parseInt(escape.slice(1), 16))); } };
export const decodedPath = (path: string) => path.replace(ESCAPE_RUN, decodedRun);

function cleanUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { return raw; }
  const path = decodedPath(url.pathname);
  const tidy = cleanPath(path);
  return !url.search && !url.hash && tidy === path ? raw : `${url.protocol}//${url.host}${tidy === "/" ? "" : tidy}`;
}

function cleanPathText(raw: string): string {
  const tidy = cleanPath(raw.replace(QUERY_TAIL, ""));
  return tidy === raw ? raw : tidy;
}

// Cleans every web address and every path written in page text, so a session id in a title, a link label or the text does not reach the agent either.
export function cleanUrlText(text: string): string {
  return text.replace(URL_TEXT, cleanUrl).replace(PATH_TEXT, cleanPathText).replace(SESSION_TEXT, "");
}

const pattern = (regex: RegExp) => `new RegExp(${JSON.stringify(regex.source)}, ${JSON.stringify(regex.flags)})`;
// The same functions for the page's isolated world, which cannot import this module; url-text.test.ts checks that both give the same result.
export const CLEAN_URL_SCRIPT = `
  const PATH_PARAMETER = ${pattern(PATH_PARAMETER)};
  const COOKIELESS_SEGMENT = ${pattern(COOKIELESS_SEGMENT)};
  const KEY_VALUE = ${pattern(KEY_VALUE)};
  const URL_TEXT = ${pattern(URL_TEXT)};
  const PATH_TEXT = ${pattern(PATH_TEXT)};
  const QUERY_TAIL = ${pattern(QUERY_TAIL)};
  const SESSION_TEXT = ${pattern(SESSION_TEXT)};
  const ESCAPE_RUN = ${pattern(ESCAPE_RUN)};
  const ASCII_ESCAPE = ${pattern(ASCII_ESCAPE)};
  const cleanPath = (path) => path.split("/").flatMap((segment) => {
    const bare = segment.replace(PATH_PARAMETER, "");
    return (bare === "" && segment !== "") || COOKIELESS_SEGMENT.test(bare) || KEY_VALUE.test(bare) ? [] : [bare];
  }).join("/") || "/";
  const decodedRun = (run) => { try { return decodeURIComponent(run); } catch { return run.replace(ASCII_ESCAPE, (escape) => String.fromCharCode(Number.parseInt(escape.slice(1), 16))); } };
  const decodedPath = (path) => path.replace(ESCAPE_RUN, decodedRun);
  const cleanUrl = (raw) => {
    let url;
    try { url = new URL(raw); } catch { return raw; }
    const path = decodedPath(url.pathname);
    const tidy = cleanPath(path);
    return !url.search && !url.hash && tidy === path ? raw : url.protocol + "//" + url.host + (tidy === "/" ? "" : tidy);
  };
  const cleanPathText = (raw) => { const tidy = cleanPath(raw.replace(QUERY_TAIL, "")); return tidy === raw ? raw : tidy; };
  const cleanUrlText = (text) => text.replace(URL_TEXT, cleanUrl).replace(PATH_TEXT, cleanPathText).replace(SESSION_TEXT, "");
`;
