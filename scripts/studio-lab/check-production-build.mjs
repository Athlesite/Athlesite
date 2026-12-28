// After `npm run build`: the Studio itself is part of the app (behind its pilot switch), but the lab around it must not be in the
// build: the mock backend, the local sign-in, the local publisher, any local key and the fictional athletes. Scans .next/static
// (served to anyone) and .next/server. Exits 1 on any hit. Run from the repository root, on a build made without local settings:
//   npm run build && node scripts/studio-lab/check-production-build.mjs
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const MARKERS = {
  // The connected lab (mock backend and its controls).
  "the mock backend controls": "Mock backend controls (development only)",
  "the mock backend's accounts": "Avery (test account A)",
  // The local authenticated lab (password sign-in, its settings and its session key).
  // (Not "signInWithPassword": the Supabase library the app ships has a method of that name.)
  "the lab's password field": "lab-password",
  "the lab's sign-in refusal": "Couldn’t sign in with those details",
  "the lab's sign-in card": "local lab · development only",
  "the lab's session key": "athlesite-studio-lab-local",
  "the lab's settings folder": ".studio-lab-local",
  "the lab's account pill": "Local lab account (development only)",
  "the lab's sign-in test id": "lab-signin",
  // Publishing is closed in the app: nothing in it knows the local publisher's address or a local key.
  "the local publisher's address": "__publisher",
  "a local key": "local-lab-publishable-",
  // The fictional athletes.
  "demo athlete data": "Harbor City University",
  "demo athlete slug": "aaliyah-grant",
};

// Words of the Studio's own lab wording that share its code (the app never shows them: AppStudio.test.tsx): not looked for here.
function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(js|css|html|json|map|txt|rsc|body)$/.test(name)) yield path;
  }
}

for (const area of [".next", ".next/static", ".next/server"]) {
  // A missing tree is not a clean build: it is a build that was not done (or not done here).
  if (!existsSync(area)) { console.error(`${area} is missing: run the production build first`); process.exit(2); }
}
let problems = 0;
for (const area of [".next/static", ".next/server"]) {
  const text = new Map();
  for (const file of files(area)) text.set(file, readFileSync(file, "utf8"));
  for (const [what, marker] of Object.entries(MARKERS)) {
    const hits = [...text].filter(([, body]) => body.includes(marker)).map(([file]) => file);
    if (hits.length > 0) { problems += 1; console.error(`FOUND ${what} ("${marker}") in ${area}: ${hits.slice(0, 3).join(", ")}`); }
  }
}
console.log(problems === 0 ? "the production build contains none of the lab, the local publisher, a local key or the demo athletes" : `${problems} problem(s)`);
process.exit(problems === 0 ? 0 : 1);
