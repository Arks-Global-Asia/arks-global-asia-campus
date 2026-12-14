import test from "node:test";
import assert from "node:assert/strict";
import { campusUrl } from "../src/session.js";

test("only standalone windows select the installed session", (t) => {
  const url = "/api/files/123?inline=1";
  t.after(() => {
    delete globalThis.window;
    delete navigator.standalone;
  });
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  assert.equal(campusUrl(url), url);
  window.matchMedia = (query) => ({ matches: query === "(display-mode: standalone)" });
  assert.equal(campusUrl(url), url + "&campus_app=1");
  delete window.matchMedia;
  navigator.standalone = true;
  assert.equal(campusUrl("/api/auth/google/start"), "/api/auth/google/start?campus_app=1");
});
