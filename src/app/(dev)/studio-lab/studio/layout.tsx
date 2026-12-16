// Willy's Studio chrome, scoped under .studio-root (generated; see scripts/studio-lab/scope-studio-css.mjs).
// Imported by the layout so the page module can be loaded by tests, which cannot import CSS.
import "@/dev/studio-lab/shell/studio.css";

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return children;
}
