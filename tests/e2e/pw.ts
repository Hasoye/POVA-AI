import { test as base, expect, type Browser, type BrowserContextOptions } from "@playwright/test";

/** Each test acts as a distinct client (the e2e server runs with TRUST_PROXY_HEADERS=1, like behind a real proxy). */
export const fakeIp = () => `10.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${1 + ((Math.random() * 250) | 0)}`;
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.setExtraHTTPHeaders({ "x-forwarded-for": fakeIp() });
    await use(context);
  }
});
export async function newClient(browser: Browser, opts: BrowserContextOptions = {}) {
  return browser.newContext({ ...opts, extraHTTPHeaders: { "x-forwarded-for": fakeIp() } });
}
export { expect };
