import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { config } from "@/proxy";

/** Next turns each matcher into a pattern over the path; this one is a plain pattern in a group. */
const matches = (path: string) => config.matcher.some((m) => new RegExp("^" + m + "$").test(path));

describe("the app proxy (session refresh) and the development-only Studio", () => {
  it("never sees the Studio's pages, render route or files", () => {
    for (const path of ["/studio-lab", "/studio-lab/", "/studio-lab/studio", "/studio-lab/render", "/studio-lab/src/site/site.js", "/studio-lab/assets/img/examples/a.webp", "/studio-lab.rsc", "/studio-lab.segments/_tree.segment.rsc", "/studio-lab/studio.rsc", "/studio-lab?athlete=x".split("?")[0]]) {
      assert.equal(matches(path), false, path);
    }
  });

  it("still sees the real app, including names that merely start the same", () => {
    for (const path of ["/", "/get-started", "/edit-profile", "/jordan-bell", "/athletes/x", "/studio-labs", "/studio-lab-x/render", "/guardian/participation", "/a/studio-lab", "/studio-lab_x", "/studio-lab2"]) {
      assert.equal(matches(path), true, path);
    }
  });

  it("still skips static assets and images", () => {
    for (const path of ["/_next/static/chunks/a.js", "/_next/image", "/favicon.ico", "/logo.svg", "/photo.webp"]) assert.equal(matches(path), false, path);
  });
});
