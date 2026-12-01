// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTracker, type ScribeEvent } from "./core";

// Three cookie jars with no usable storage (BUG-680):
// - opaque origin (iframe sandbox without allow-same-origin): getter and setter both throw;
// - readable getter, setter throws;
// - readable getter, setter silently ignored (cookies blocked).
const sandboxError = () => new DOMException("The document is sandboxed and lacks the 'allow-same-origin' flag.", "SecurityError");
const JARS: Record<string, PropertyDescriptor> = {
  "getter and setter throw": { get() { throw sandboxError(); }, set() { throw sandboxError(); } },
  "readable getter, throwing setter": { get() { return ""; }, set() { throw sandboxError(); } },
  "readable getter, ignored setter": { get() { return ""; }, set() {} },
};

function capture() {
  const sent: ScribeEvent[] = [];
  Object.defineProperty(navigator, "sendBeacon", { value: vi.fn().mockReturnValue(false), configurable: true });
  vi.stubGlobal("fetch", vi.fn((_u: string, init: { body: string }) => {
    sent.push(...JSON.parse(init.body).events);
    return Promise.resolve(undefined);
  }));
  return sent;
}

describe.each(Object.entries(JARS))("createTracker with no usable cookie jar: %s", (_name, jar) => {
  afterEach(() => {
    delete (document as unknown as Record<string, unknown>).cookie;
    vi.unstubAllGlobals();
    history.replaceState({}, "", "/");
  });

  it("boots, sends no disposable anonymous_id across two trackers, keeps the URL click id, identify() sends nothing", () => {
    Object.defineProperty(document, "cookie", { configurable: true, ...jar });
    history.replaceState({}, "", "/landing?scribe_click_id=click-abc");
    const sent = capture();
    for (let i = 0; i < 2; i++) {
      const tracker = createTracker({ site: "ws-1" });
      tracker.identify("user-1", { plan: "pro" });
      tracker.track("page_view");
      tracker.flush();
    }
    expect(sent.map((e) => e.name)).toEqual(["page_view", "page_view"]);
    for (const e of sent) {
      expect(e.anonymous_id).toBeUndefined();
      expect(e.user_id).toBeUndefined();
      expect(e.click_id).toBe("click-abc");
    }
  });
});

// A jar that keeps host-only cookies but silently refuses the configured Domain (a cookieDomain the
// browser won't accept for this host): the identity cookies would never persist, so the probe must
// run on the identity's Domain, not host-only.
describe("createTracker with a refused cookieDomain", () => {
  afterEach(() => {
    delete (document as unknown as Record<string, unknown>).cookie;
    vi.unstubAllGlobals();
    history.replaceState({}, "", "/");
  });

  it("sends no disposable anonymous_id across two trackers, keeps the URL click id, identify() sends nothing", () => {
    const jar = new Map<string, string>();
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
      set: (v: string) => {
        if (/;\s*Domain=/i.test(v)) return; // refused, silently
        const [pair] = v.split(";");
        const eq = pair.indexOf("=");
        if (/Max-Age=0/.test(v)) jar.delete(pair.slice(0, eq));
        else jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      },
    });
    history.replaceState({}, "", "/landing?scribe_click_id=click-abc");
    const sent = capture();
    for (let i = 0; i < 2; i++) {
      const tracker = createTracker({ site: "ws-1", cookieDomain: "example.com" });
      tracker.identify("user-1", { plan: "pro" });
      tracker.track("page_view");
      tracker.flush();
    }
    expect(sent.map((e) => e.name)).toEqual(["page_view", "page_view"]);
    for (const e of sent) {
      expect(e.anonymous_id).toBeUndefined();
      expect(e.user_id).toBeUndefined();
      expect(e.click_id).toBe("click-abc");
    }
    // the host-only jar stays usable: nothing of ours is left in it
    expect(jar.size).toBe(0);
  });
});
