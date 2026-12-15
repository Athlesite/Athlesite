import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadExamples } from "@/dev/studio-lab/examples";
import { buildLabPage, DEVICES } from "@/dev/studio-lab/state";
import { SANDBOX, StudioLabView } from "@/dev/studio-lab/view";
import { render } from "@/test-support/render";

const examples = await loadExamples();
const ORIGIN = "http://localhost:3000";

describe("preview page view", () => {
  it("isolates the frame: scripts only, no same-origin, popups, forms, top navigation or modals", async () => {
    assert.equal(SANDBOX, "allow-scripts");
    const page = buildLabPage({ athlete: "aaliyah-grant", look: "editorial" }, ORIGIN, examples);
    const view = await render(<StudioLabView page={page} />);
    const frame = view.container.querySelector("iframe")!;
    assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
    for (const t of ["same-origin", "popups", "forms", "top-navigation", "modals", "downloads", "pointer-lock"]) {
      assert.ok(!frame.getAttribute("sandbox")!.includes(t), t);
    }
    assert.ok(!frame.hasAttribute("src"), "content is inline, not loaded from an address");
    assert.equal(frame.getAttribute("referrerpolicy"), "no-referrer");
    assert.ok(frame.getAttribute("srcdoc")!.includes('class="look-editorial'));
    await view.unmount();
  });

  it("a refused profile shows a plain message and no frame", async () => {
    const huge = { x: { data: { slug: "x", junk: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ["k" + i, 1])) }, design: {} } };
    const view = await render(<StudioLabView page={buildLabPage({ athlete: "x" }, ORIGIN, huge)} />);
    assert.ok(view.container.querySelector('[data-testid="rejected"]'));
    assert.equal(view.container.querySelector("iframe"), null);
    await view.unmount();
  });

  it("Desktop and Phone set the frame width the page's own breakpoints react to", async () => {
    for (const device of ["desktop", "phone"] as const) {
      const page = buildLabPage({ athlete: "aaliyah-grant", device }, ORIGIN, examples);
      const view = await render(<StudioLabView page={page} />);
      const frame = view.container.querySelector("iframe")!;
      assert.equal(frame.getAttribute("data-device"), device);
      assert.equal(frame.getAttribute("width"), String(DEVICES[device].width));
      await view.unmount();
    }
    assert.ok(DEVICES.phone.width <= 430 && DEVICES.desktop.width >= 1024);
  });

  it("offers every look, both devices and both views, and marks the current ones", async () => {
    const page = buildLabPage({ athlete: "aaliyah-grant", look: "prospect", device: "phone" }, ORIGIN, examples);
    const view = await render(<StudioLabView page={page} />);
    const links = [...view.container.querySelectorAll("a")];
    const current = links.filter((a) => a.getAttribute("aria-current") === "true").map((a) => a.textContent);
    for (const label of ["Prospect", "Phone", "Full", "Off", "Fallback", "aaliyah-grant"]) assert.ok(current.includes(label), label);
    for (const label of ["Cinematic", "Editorial", "Highlight", "Portrait", "Prospect", "Desktop", "Public"]) {
      assert.ok(links.some((a) => a.textContent === label), label);
    }
    assert.match(view.container.textContent ?? "", /Fictional athletes/);
    await view.unmount();
  });
});
