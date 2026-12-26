import { z } from "zod";

export const PRINT_CHECK_WORLD = "manuscript-print-check";

// Runs in an isolated world, so page scripts can neither see nor replace it; it returns flags and form hosts, never page text or values.
export const PRINT_CHECK = String.raw`(() => {
  const credential = 'input[type="password" i], input[autocomplete~="one-time-code" i], input[autocomplete~="current-password" i], input[autocomplete~="new-password" i]';
  const signInWords = /\b(?:sign|log)[\s-]?(?:in|on)\b|\blogin\b|\bsso\b|\bauthenticat/i;
  const signedInText = /\b(?:signed|logged)\s+in\s+as\b/i;
  const signOut = /^\s*(?:sign|log)[\s-]?out\s*$/i;
  const plain = new Set(["hidden", "search", "submit", "button", "reset", "checkbox", "radio", "image", "file", "range", "color"]);
  const visible = (element) => typeof element.checkVisibility === "function" ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : element.getClientRects().length > 0;
  const roots = [];
  const seen = new Set();
  const walk = (root) => {
    if (!root || seen.has(root)) return;
    seen.add(root);
    roots.push(root);
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) walk(element.shadowRoot);
      if (element.tagName === "IFRAME" || element.tagName === "FRAME") {
        let inner = null;
        try { inner = element.contentDocument; } catch {}
        walk(inner);
      }
    }
  };
  walk(document);
  const result = { credentialField: false, signInForm: false, signedIn: false, formHosts: [] };
  const hosts = new Set();
  for (const root of roots) {
    if (root.querySelector(credential)) result.credentialField = true;
    for (const input of root.querySelectorAll('input[autocomplete~="username" i]')) if (visible(input)) result.signInForm = true;
    for (const form of root.querySelectorAll("form")) {
      try { hosts.add(new URL(form.getAttribute("action") || "", form.ownerDocument.baseURI).hostname); } catch {}
      const words = [form.getAttribute("action"), form.getAttribute("name"), form.id, form.getAttribute("aria-label"), form.innerText];
      for (const control of form.querySelectorAll("input, button")) {
        words.push(control.getAttribute("name"), control.id, control.getAttribute("autocomplete"), control.getAttribute("aria-label"), control.getAttribute("placeholder"));
        if (control.tagName === "BUTTON" || control.type === "submit") words.push(control.value, control.textContent);
      }
      const entry = [...form.querySelectorAll("input")].some((input) => !plain.has(input.type) && visible(input));
      if (entry && signInWords.test(words.filter(Boolean).join(" "))) result.signInForm = true;
    }
    for (const element of root.querySelectorAll("a, button, [role=button], [role=menuitem]")) {
      if (signOut.test(element.textContent || "") && visible(element)) result.signedIn = true;
    }
    const text = root.nodeType === 9 ? (root.body ? root.body.innerText : "") : root.textContent;
    if (signedInText.test(text || "")) result.signedIn = true;
  }
  result.formHosts = [...hosts].slice(0, 50);
  return result;
})()`;

export const printCheckResult = z.object({
  credentialField: z.boolean(), signInForm: z.boolean(), signedIn: z.boolean(), formHosts: z.array(z.string().max(253)).max(50),
}).strict();
export type PrintCheck = z.infer<typeof printCheckResult>;

export const SIGN_IN_HOST = /^(?:login|signin|sign-in|auth|sso|idp|accounts?|myaccount|shibboleth|wayf)[.-]/i;

export function printRefusal(check: PrintCheck, signInHost: (host: string) => boolean): string | null {
  if (check.credentialField) return "The page has a password or one-time-code field, so it was not printed.";
  if (check.signInForm || check.formHosts.some((host) => SIGN_IN_HOST.test(host) || signInHost(host))) return "The page shows a sign-in form, so it was not printed.";
  if (check.signedIn) return "The page shows a signed-in account, so it was not printed.";
  return null;
}
