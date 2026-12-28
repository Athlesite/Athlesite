import { createDefaultDesignSettings, serializeDesignSettings } from "@/lib/design-settings";
import type { StudioProfile } from "@/lib/studio-draft-mapping";

/** A Studio profile like Willy's: our 23 fields, plus Studio-only ones, plus the v1.2 design keys. */
export function studioProfile(): StudioProfile {
  const design = serializeDesignSettings(createDefaultDesignSettings()) as Record<string, unknown>;
  return {
    data: {
      slug: "test-athlete",
      firstName: "Test",
      lastName: "Athlete",
      sport: "Football",
      position: "Defender",
      classYear: "2027",
      schoolOrTeam: "Test High",
      city: "Columbus",
      state: "OH",
      heightIn: 73,
      weightLb: null,
      bio: "A short story.",
      heroPhotoPositionX: 0.5,
      heroPhotoPositionY: 0.3,
      heroPhotoZoom: 1,
      highlightLinks: [],
      recruitingStatus: "undecided",
      recruitingContact: "",
      recruitingNotes: "",
      social: { instagram: "@test", twitter: "", tiktok: "", hudl: "", youtube: "", website: "" },
      nilOpen: false,
      nilContact: "",
      nilInterests: "",
      // Studio-only
      jerseyNumber: "14",
      tagline: "",
      stats: [{ label: "Yards", value: "842" }],
      milestones: [],
      heroPhotoUrl: "assets/img/example.webp",
      level: "high_school",
    },
    design: { ...design, motion: "full", layout: { ...(design.layout as object), shade: true } },
  };
}
