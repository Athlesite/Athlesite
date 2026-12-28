// The Studio with its stylesheets, for the app's page. Tests import AppStudio directly, because they cannot import CSS.
import "@/studio/shell/studio.css";
import "@/lib/studio-render/ported/card.css"; // the cover cards; every selector is in the card's own .ac namespace
import "@/studio/shell/connected.css";
import "@/studio/shell/bar.css"; // the design-v1.12 top bar; after the others, which it overrides
import "@/studio/app/app.css";

export { AppStudio } from "@/studio/app/AppStudio";
