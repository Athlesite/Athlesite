// After `npm run build`: the development-only Studio and the fictional athletes must not be in the
// build. Scans .next/static (served to anyone) and .next/server for markers of the shell's code and
// stylesheet and of the demo data. Exits 1 on any hit. Run from the repository root:
//   npm run build && node scripts/studio-lab/check-production-build.mjs
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const MARKERS = {
  // The shell (client code and Willy's scoped stylesheet): nowhere in a production build.
  "the shell's status text": "Mock only: nothing is stored",
  "the shell's stylesheet": ".studio-root",
  "the test-athlete menu": "Test athlete",
  // The fictional athletes: nowhere in a production build.
  "demo athlete data": "Harbor City University",
  "demo athlete slug": "aaliyah-grant",
};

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
console.log(problems === 0 ? "the production build contains neither the Studio shell nor the demo athletes" : `${problems} problem(s)`);
process.exit(problems === 0 ? 0 : 1);
