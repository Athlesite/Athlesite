/**
 * A real browser on this computer for the hand-run journeys (publisher/browser-journey.mjs, studio-lab/app-journey.mjs): the installed
 * Chrome or Edge without a window, driven by its own input events. It can resolve no address but this computer's. LOCAL ONLY.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { sleep, until } from "../publisher/world.mjs";

const CHROME = process.env.ATHLESITE_BROWSER ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

export const freePort = () => new Promise((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });

/** `temp`: a folder of the caller's for browser profiles and made-up photos. `pictures`: where screenshots go, or null. */
export function browserTools({ temp, pictures }) {
  /** A picture a browser really draws: a tall gradient, another one for every `tone`. */
  function photoFile(tone) {
    const [w, h] = [600, 750];
    const rows = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) rows.set([(x / w) * 200, (y / h) * 200, tone], y * (w * 3 + 1) + 1 + x * 3);
    const chunk = (type, data) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
      size.writeUInt32BE(data.length);
      sum.writeUInt32BE(crc32(body));
      return Buffer.concat([size, body, sum]);
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0);
    head.writeUInt32BE(h, 4);
    head.set([8, 2, 0, 0, 0], 8);
    const file = join(temp, `photo-${tone}.png`);
    writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]));
    return file;
  }

  async function openBrowser(program = CHROME) {
    const profile = mkdtempSync(join(temp, "browser-"));
    const child = spawn(program, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-background-networking", "--disable-component-update", "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost", "about:blank"], { stdio: "ignore", windowsHide: true });
    let at;
    await until("the browser starts", () => { try { at = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n"); return at.length > 1; } catch { return false; } }, 30_000);
    const socket = new WebSocket(`ws://127.0.0.1:${at[0]}${at[1].trim()}`);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    let last = 0;
    const waiting = new Map();
    const listeners = new Map();
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.fail(new Error(m.error.message)); else w.done(m.result); } else listeners.get(m.sessionId)?.(m.method, m.params);
    };
    const send = (method, params = {}, sessionId) => new Promise((done, fail) => { waiting.set((last += 1), { done, fail }); socket.send(JSON.stringify({ id: last, method, params, sessionId })); });

    /** A tab with cookies and storage of its own. */
    async function tab() {
      const { browserContextId } = await send("Target.createBrowserContext");
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const ask = (method, params) => send(method, params, sessionId);
      const [outside, errors, loaded] = [new Set(), [], { status: 0 }];
      listeners.set(sessionId, (method, p) => {
        if (method === "Network.requestWillBeSent" && /^(https?|wss?):/.test(p.request.url) && !["127.0.0.1", "localhost"].includes(new URL(p.request.url).hostname)) outside.add(new URL(p.request.url).host);
        if (method === "Network.responseReceived" && p.type === "Document") loaded.status = p.response.status;
        if (method === "Runtime.exceptionThrown") errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text);
      });
      for (const domain of ["Page", "Runtime", "Network", "DOM"]) await ask(`${domain}.enable`);
      const run = async (work, ...args) => {
        const { result, exceptionDetails } = await ask("Runtime.evaluate", { expression: `(${work})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      };
      const has = (selector) => run((s) => document.querySelector(s) !== null, selector);
      const picture = async (name) => { if (pictures) writeFileSync(join(pictures, `${name}.png`), Buffer.from((await ask("Page.captureScreenshot", { format: "png" })).data, "base64")); };
      /** Where a real click would land on this element, once it is still and nothing covers it. */
      const reach = async (selector, n) => {
        let at = null;
        await until(`${selector} can be pressed`, async () => {
          const next = await run((s, i) => {
            const el = document.querySelectorAll(s)[i];
            if (!el || el.disabled) return null;
            el.scrollIntoView({ block: "center", behavior: "instant" });
            const r = el.getBoundingClientRect();
            const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
            const top = document.elementFromPoint(x, y);
            return top && (el.contains(top) || top.contains(el)) && r.width > 0 ? [x, y] : null;
          }, selector, n);
          const still = next && at && next[0] === at[0] && next[1] === at[1];
          at = next;
          if (!still) await sleep(40);
          return still;
        }, 10_000).catch(async (error) => {
          await picture("cannot-press");
          throw new Error(await run((s, i) => { const el = document.querySelectorAll(s)[i]; const r = el?.getBoundingClientRect(); const over = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return `${s}: ${r ? JSON.stringify(r) : "missing"}, under ${over?.outerHTML.slice(0, 150)}`; }, selector, n), { cause: error });
        });
        return at;
      };
      return {
        outside, errors, loaded, run, has, picture,
        size: (width, height, mobile) => ask("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }),
        async go(url) { await run(() => { window.__before = true; }); await ask("Page.navigate", { url }); await until(`${url} loads`, () => run((u) => !window.__before && document.readyState === "complete" && location.origin === new URL(u).origin, url).catch(() => false), 60_000); },
        async press(selector, n = 0) {
          const [x, y] = await reach(selector, n);
          for (const type of ["mousePressed", "mouseReleased"]) await ask("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
        },
        async write(selector, text) {
          await until(`${selector} is there`, () => has(selector));
          await run((s) => { const el = document.querySelector(s); el.scrollIntoView({ block: "center" }); el.focus(); el.select(); }, selector);
          await ask("Input.insertText", { text });
        },
        async file(selector, path) {
          await until(`${selector} is there`, () => has(selector));
          const { root } = await ask("DOM.getDocument");
          const { nodeId } = await ask("DOM.querySelector", { nodeId: root.nodeId, selector });
          await ask("DOM.setFileInputFiles", { nodeId, files: [path] });
        },
        /** One key, as a keyboard sends it: "Tab", "Enter", "ArrowDown", "Escape", "z" with { ctrl: true }. */
        async key(key, { ctrl = false, shift = false } = {}) {
          const code = { Tab: 9, Enter: 13, Escape: 27, " ": 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key] ?? key.toUpperCase().charCodeAt(0);
          const text = key === "Enter" ? "\r" : key.length === 1 && !ctrl ? key : undefined;
          const event = { key, windowsVirtualKeyCode: code, code: key.length === 1 && key !== " " ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key, modifiers: (ctrl ? 2 : 0) + (shift ? 8 : 0) };
          await ask("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, ...(text ? { text } : {}) });
          await ask("Input.dispatchKeyEvent", { type: "keyUp", ...event });
        },
        reload: async () => { await run(() => { window.__before = true; }); await ask("Page.reload"); await until("the page is loaded again", () => run(() => !window.__before && document.readyState === "complete").catch(() => false), 60_000); },
        /** Requests whose address matches lose their connection from now on ("*" stands for anything). None again: `block()`. */
        block: (...urls) => ask("Network.setBlockedURLs", { urls }),
        /** What the browser stores for this page, as text. */
        stored: () => run(() => JSON.stringify([{ ...sessionStorage }, { ...localStorage }])),
        close: () => send("Target.disposeBrowserContext", { browserContextId }),
      };
    }
    return { tab, close: async () => { await send("Browser.close").catch(() => undefined); socket.close(); await new Promise((done) => (child.exitCode !== null ? done() : child.once("exit", done))); } };
  }

  return { photoFile, openBrowser };
}
