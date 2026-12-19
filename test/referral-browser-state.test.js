import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import vm from "node:vm";

const source = await fs.readFile(new URL("../../frontend/assets/js/customer-auth.js", import.meta.url), "utf8");
function browser(path, saved = new Map()) {
  const handlers = {}, requests = [];
  const setLocation = (value) => {
    const url = new URL(value, "https://digione.az");
    Object.assign(location, { href: url.href, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash });
  };
  const location = { assign(value) { location.assigned = value; } };
  setLocation(path);
  const input = {
    value: "",
    addEventListener(name, callback) { handlers[name] = callback; },
    focus() {},
  };
  const node = () => ({ hidden: false, disabled: false, setAttribute() {}, removeAttribute() {}, addEventListener() {}, isConnected: true });
  const notice = node(), google = node(), googleNote = node(), eye = node(), sw = node();
  const form = {
    elements: { referral: input, terms: { checked: true, focus() {} } },
    querySelector() { return notice; },
    addEventListener() {},
  };
  const root = {
    classList: { add() {} },
    querySelector(selector) {
      return ({ form, "[data-auth-google]": google, "[data-google-note]": googleNote, "[data-auth-eye]": eye, "[data-auth-switch]": sw })[selector] || null;
    },
  };
  const window = {
    DigioneApi: {
      async request(path, options) {
        requests.push({ path, options });
        return path.endsWith("/status") ? { available: true } : { url: "https://accounts.google.com/o/oauth2/v2/auth" };
      },
    },
    addEventListener() {},
  };
  vm.runInNewContext(source, {
    window, location, URL, URLSearchParams, matchMedia: () => ({ matches: false }),
    document: { querySelector: () => null, addEventListener() {} },
    history: { replaceState: (_state, _title, value) => setLocation(value), pushState: (_state, _title, value) => setLocation(value) },
    sessionStorage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  return { window, root, input, google, handlers, saved, requests, location };
}

test("Referral survives page reload and login/registration and Google redirects in the same tab", async () => {
  const code = "1234567890abcdef12345678";
  const first = browser("/register?ref=" + code);
  first.window.DigioneAuth.mount(first.root, { mode: "register" });
  assert.equal(first.input.value, code);
  const refreshed = browser("/register", first.saved);
  refreshed.window.DigioneAuth.mount(refreshed.root, { mode: "register" });
  assert.equal(refreshed.input.value, code);
  const login = browser("/login?next=%2Frewards", first.saved);
  login.window.DigioneAuth.mount(login.root, { mode: "login" });
  await login.google.onclick();
  const started = login.requests.find((r) => r.path === "auth/google/start");
  assert.equal(started.options.body.referral, code);
  assert.equal(started.options.body.next, "/rewards");
  assert.match(login.location.assigned, /^https:\/\/accounts.google.com\//);
  login.window.DigioneAuth.clearReferral();
  const later = browser("/register", first.saved);
  later.window.DigioneAuth.mount(later.root, { mode: "register" });
  assert.equal(later.input.value, "");
});

test("Referral input can be removed, replaced, or expires; malformed links are not saved", () => {
  const code = "a".repeat(24), replacement = "b".repeat(24);
  const first = browser("/register?ref=" + code);
  first.window.DigioneAuth.mount(first.root, { mode: "register" });
  first.input.value = replacement;
  first.handlers.input();
  assert.equal(first.location.search, "");
  const refreshed = browser("/register", first.saved);
  refreshed.window.DigioneAuth.mount(refreshed.root, { mode: "register" });
  assert.equal(refreshed.input.value, replacement);
  refreshed.input.value = "";
  refreshed.handlers.input();
  const empty = browser("/register", first.saved);
  empty.window.DigioneAuth.mount(empty.root, { mode: "register" });
  assert.equal(empty.input.value, "");
  first.saved.set("digione:pending-referral", JSON.stringify({ code, expires: 1 }));
  const expired = browser("/register", first.saved);
  expired.window.DigioneAuth.mount(expired.root, { mode: "register" });
  assert.equal(expired.input.value, "");
  const malformed = browser("/register?ref=invalid", first.saved);
  malformed.window.DigioneAuth.mount(malformed.root, { mode: "register" });
  assert.equal(malformed.input.value, "invalid");
  assert.equal(first.saved.size, 0);
});
