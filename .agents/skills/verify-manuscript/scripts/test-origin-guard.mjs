import assert from "node:assert/strict";
import { assertInstancePageOrigin, resolveInstanceUrl } from "./verify.mjs";

const RUN_URL = "http://127.0.0.1:3102";

assert.equal(resolveInstanceUrl("/", RUN_URL), "http://127.0.0.1:3102/");
assert.equal(resolveInstanceUrl("/s/literature-gap?agent=structure", RUN_URL), "http://127.0.0.1:3102/s/literature-gap?agent=structure");
assert.equal(resolveInstanceUrl("http://127.0.0.1:3102/s/intro", RUN_URL), "http://127.0.0.1:3102/s/intro");

for (const bad of [
  "http://127.0.0.1:3000/",
  "http://127.0.0.1:3000/s/intro",
  "http://localhost:3102/",
  "//127.0.0.1:3000/s/intro",
  "https://example.com/",
  "http://[::1",
]) {
  assert.throws(() => resolveInstanceUrl(bad, RUN_URL), /outside this instance|invalid navigation target/);
}

assert.doesNotThrow(() => assertInstancePageOrigin("about:blank", RUN_URL, "click"));
assert.doesNotThrow(() => assertInstancePageOrigin("http://127.0.0.1:3102/s/intro", RUN_URL, "click"));
assert.throws(
  () => assertInstancePageOrigin("http://127.0.0.1:3000/s/intro", RUN_URL, "click"),
  /refusing click: browser is at http:\/\/127\.0\.0\.1:3000\/s\/intro, outside this instance/,
);
assert.throws(
  () => assertInstancePageOrigin("not a url", RUN_URL, "fill"),
  /refusing fill: browser is at invalid URL/,
);

console.log("test-origin-guard.mjs: all assertions passed");
