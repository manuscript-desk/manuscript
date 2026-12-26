// Only a refusal's fixed text may reach the agent: any other error can carry a profile path or the content of a profile file.
const brand = Symbol.for("manuscript.research-browser.refusal");

export class BrowserRefusal extends Error {
  readonly [brand] = true;

  static [Symbol.hasInstance](value: unknown): boolean {
    return this === BrowserRefusal ? value instanceof Error && brand in value : Function.prototype[Symbol.hasInstance].call(this, value);
  }
}
