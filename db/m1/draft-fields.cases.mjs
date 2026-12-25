/**
 * Accept and reject cases shared by the application (src/lib/draft-fields.ts) and
 * the database (01_draft_field_validation.sql).
 *
 * Every `json` is the raw JSON text of one field's value, so both sides are given
 * exactly the same characters. Run by scripts/m1-draft-fields-sql.test.mjs.
 *
 *   code        both must refuse the value, with this `field:code`. Absent: the
 *               application accepts it.
 *   normalized  the application changes the value before sending it. The database
 *               accepts the changed value and refuses the original.
 *   stricter    the application accepts the value and the database refuses it, with
 *               this code. Every one is a difference listed in README.md.
 *   sqlCode     both refuse, but the database reports it differently. `error` means
 *               PostgreSQL refuses to read the JSON at all.
 */

export const OWNER = "3f2b8c1e-5d47-4a90-9e6b-0c1d2e3f4a5b";
const OTHER = "9d1c7b6a-1111-4222-8333-444455556666";
const ID = "dQw4w9WgXcQ";

const j = JSON.stringify;
const repeat = (text, times) => j(text.repeat(times));

/** The design as it was written before 07_design_settings.sql: no motion and no shade, which then mean their defaults. */
export const DESIGN_BEFORE_07 = {
  look: "cinematic",
  palette: "",
  accent: "",
  type: "",
  photo: "",
  layout: { cover: "", stats: "", gallery: "", film: "", mirror: false },
  order: null,
  hidden: [],
  intro: true,
};

export const DEFAULT_DESIGN = {
  ...DESIGN_BEFORE_07,
  layout: { ...DESIGN_BEFORE_07.layout, shade: true },
  motion: "full",
};
/** Every section once, as a saved order must be. */
const FULL_ORDER = ["story", "film", "stats", "results", "custom", "milestones", "gallery", "nil", "details"];

/** A complete, acceptable draft. Each case replaces one field of it. */
export const BASE = {
  slug: "test-athlete",
  first_name: "Test",
  last_name: "",
  sport: "",
  position: "",
  class_year: "",
  school_or_team: "",
  city: "",
  state: "",
  height_in: null,
  weight_lb: null,
  bio: "",
  hero_photo_position_x: 0.5,
  hero_photo_position_y: 0,
  hero_photo_zoom: 1,
  hero_photo_path: `${OWNER}/hero/abc.jpg`,
  profile_photo_path: null,
  highlight_links: [],
  recruiting_status: "undecided",
  recruiting_contact: "",
  recruiting_notes: "",
  social_instagram: "",
  social_twitter: "",
  social_tiktok: "",
  social_hudl: "",
  social_youtube: "",
  social_website: "",
  nil_open: false,
  nil_contact: "",
  nil_interests: "",
  design_settings: DEFAULT_DESIGN,
};

export const SHORT_TEXT_FIELDS = [
  "first_name", "last_name", "sport", "position", "class_year", "school_or_team", "city",
  "state", "recruiting_contact", "recruiting_notes", "social_instagram", "social_twitter",
  "social_tiktok", "social_hudl", "social_youtube", "social_website", "nil_contact",
  "nil_interests",
];

/** Keys an athlete may never set. */
export const PRIVILEGED_KEYS = [
  "id", "owner_user_id", "ownerUserId", "draft_id", "draftId", "revision", "is_published",
  "isPublished", "design_settings_version", "hero_source_path", "hero_source_sha256",
  "created_at", "updated_at",
];

const field = (name, rows) => rows.map(([json, rest = {}]) => ({ field: name, json, ...rest }));
const refuse = (name, code, values) =>
  values.map((json) => ({ field: name, json, code: `${name}${code}` }));

const text = SHORT_TEXT_FIELDS.flatMap((name) => [
  ...field(name, [['""'], [repeat("a", 500)], [repeat("🏟", 500)], [j("São Paulo\n🏟")]]),
  ...refuse(name, ":too-long", [repeat("a", 501), repeat("🏟", 501)]),
  ...refuse(name, ":wrong-type", ["null", "1", "true", "[]", "{}"]),
  { field: name, json: '"a\\u0000b"', code: `${name}:invalid-characters`, sqlCode: "error" },
  { field: name, json: '"\\ud800"', code: `${name}:invalid-characters`, sqlCode: "error" },
]);

const bio = [
  ...field("bio", [[repeat("é", 5000)], [repeat("🏟", 5000)]]),
  ...refuse("bio", ":too-long", [repeat("a", 5001), repeat("a", 100_000)]),
  ...refuse("bio", ":wrong-type", ["null", "0"]),
];

const slug = [
  ...field("slug", [['"abc"'], ['"a1-b2"'], ['"abc-"'], [repeat("a", 30)]]),
  ...refuse("slug", ":invalid-slug", [
    '""', '"ab"', repeat("a", 31), '"1abc"', '"-abc"', '"a--b"', '"Abc"', '"a b"', '"a_b"',
    '"a/b"', '" abc"', '"abc\\n"', '"abc\\nabc"', '"ábc"', '"abс"' /* Cyrillic es */,
  ]),
  ...refuse("slug", ":wrong-type", ["null", "1"]),
];

const body = [
  ["height_in", 12, 108],
  ["weight_lb", 20, 800],
].flatMap(([name, min, max]) => [
  ...field(name, [["null"], ["0"], ["-0"], [`${min}`], [`${max}`], [`${min}.0`], [`${min}e0`]]),
  ...refuse(name, ":out-of-range", [`${min - 1}`, `${max + 1}`, "1", "-1", "2147483648", "1e300"]),
  ...refuse(name, ":wrong-type", [`${min}.5`, `"${min}"`, "true", "[]", "{}"]),
  // JavaScript reads both as something other than the number that was written.
  { field: name, json: "1e400", code: `${name}:wrong-type`, sqlCode: `${name}:out-of-range` },
  { field: name, json: `${min}.${"0".repeat(30)}1`, normalized: true },
]);

const hero = [
  ...["hero_photo_position_x", "hero_photo_position_y"].flatMap((name) => [
    ...field(name, [["0"], ["1"], ["0.123456789012345"], ["5.551115123125783e-17"]]),
    // More digits than JavaScript keeps. Sent directly, all of them are stored.
    ...field(name, [["0.123456789012345678901"]]),
    ...refuse(name, ":out-of-range", ["-0.01", "1.01", "1e300"]),
    ...refuse(name, ":wrong-type", ["null", '"0.5"', "true"]),
    { field: name, json: "5e-300", stricter: `${name}:out-of-range` },
  ]),
  ...field("hero_photo_zoom", [["1"], ["1.8"], ["1.799999999999"]]),
  ...refuse("hero_photo_zoom", ":out-of-range", ["0", "0.99", "1.81"]),
  ...refuse("hero_photo_zoom", ":wrong-type", ["null", '"1"']),
];

const paths = [
  ["hero_photo_path", "hero", "profile"],
  ["profile_photo_path", "profile", "hero"],
].flatMap(([name, slot, wrongSlot]) => {
  const longest = 500 - `${OWNER}/${slot}/`.length;
  return [
    ...field(name, [
      ["null"],
      [j(`${OWNER}/${slot}/abc.webp`)],
      [j(`${OWNER}/${slot}/...`)],
      [j(`${OWNER}/${slot}/${"a".repeat(longest)}`)],
    ]),
    ...refuse(name, ":too-long", [j(`${OWNER}/${slot}/${"a".repeat(longest + 1)}`)]),
    ...refuse(name, ":wrong-type", ["1", "{}", "[]", "false"]),
    ...refuse(
      name,
      ":invalid-path",
      [
        "",
        `${OTHER}/${slot}/abc.jpg`,
        `${OWNER.toUpperCase()}/${slot}/abc.jpg`,
        `${OWNER}/${wrongSlot}/abc.jpg`,
        `${OWNER}/${slot}`,
        `${OWNER}/${slot}/`,
        `${OWNER}/${slot}/.`,
        `${OWNER}/${slot}/..`,
        `${OWNER}/${slot}/a/b.jpg`,
        `${OWNER}/${slot}/../${slot}/b.jpg`,
        `${OWNER}/${slot}/a b.jpg`,
        `${OWNER}/${slot}/a%2Fb.jpg`,
        `${OWNER}/${slot}/é.jpg`,
        `${OWNER}/${slot}/a.jpg\n`,
        `/${OWNER}/${slot}/abc.jpg`,
        ` ${OWNER}/${slot}/abc.jpg`,
        `${OWNER}\\${slot}\\abc.jpg`,
        `${OWNER}-x/${slot}/abc.jpg`,
        "https://example.com/x.jpg",
      ].map(j)
    ),
  ];
});

const link = (url) => j([{ label: "Film", url }]);
const links = (urls, rest) => urls.map((url) => ({ field: "highlight_links", json: link(url), ...rest }));
const insecure = { code: "highlight_links[0].url:insecure-url" };
const printedEmpty = '[{"url": "", "label": ""}]';
const sizedLink = (length) => j([{ label: "", url: "https://".padEnd(length, "a") }]);

const highlights = [
  ...links([
    "",
    "https://www.hudl.com/video/1",
    "HTTPS://Example.com/a?b=c#d",
    "https://example.com",
    "https://example.com:8443/x",
    "https://example.com?x",
    "https://example.com#x",
    "https://a_b.example/x",
    "https://localhost/x",
    "https://example.com/é/🏟",
    `youtube.com/watch?v=${ID}`,
    `www.youtube.com/shorts/${ID}`,
    `WWW.YouTube.com/embed/${ID}/`,
    `http://youtu.be/${ID}`,
    `youtu.be/${ID}?t=10#x`,
    `http://music.youtube.com/watch?list=x&v=${ID}&t=1`,
    `https://m.youtube.com/embed/${ID}`,
  ]),
  ...links(["   ", " https://example.com/film ", "\u00a0https://example.com/film\n", "\ufeffhttps://example.com"], {
    normalized: true,
  }),
  ...links(
    [
      "http://www.hudl.com/video/1",
      "www.hudl.com/video/1",
      "//evil.example",
      "/relative",
      "javascript:alert(1)",
      "java\nscript:alert(1)",
      `javascript://youtube.com/watch?v=${ID}%0aalert(1)`,
      "data:text/html,x",
      "mailto:a@example.com",
      "ftp://example.com",
      "https:example.com",
      "https:/example.com",
      "https://",
      "https:///example.com",
      "https://?x",
      "https://#x",
      "https://a b.com",
      "https://\\evil.example",
      "https://example.com\\@evil.example",
      "https://example.com/a b",
      "https://example.com/a\u2028b",
      // Malformed addresses.
      "https://example.com:99999/",
      "https://example.com:x/",
      "https://exa%mple.com/",
      "https://exa<mple.com/",
      "https://[::1/",
      "https://1.2.3.256/",
      "http://youtube.com/notavideo",
      "http://youtube.com/watch",
      `http://youtube.com/watch?v=${ID}x`,
      `http://youtube.com/watch?v=&v=${ID}`,
      `http://youtube.com/watch?v&v=${ID}`,
      `http://youtube.com/watch?%76=x&v=${ID}`,
      `http://youtube.com/watch#?v=${ID}`,
      `http://youtube.com/Watch?v=${ID}`,
      `http://youtube.com/shorts/${ID}x`,
      `http://youtu.be/${ID}/../x`,
      `http://youtube.com.evil.example/watch?v=${ID}`,
      `http://evil.example/youtube.com/watch?v=${ID}`,
      `http://youtube.com@evil.example/watch?v=${ID}`,
      `http://evilyoutube.com/watch?v=${ID}`,
    ],
    insecure
  ),
  // Pilot policy: addresses that can work in a browser, refused by both sides because
  // only a full URL parser could judge them.
  ...links(
    [
      "https://xn--a/",
      "https://user@example.com/",
      "https://192.168.0.1/",
      "https://[::1]/",
      "https://münchen.example/",
      "https://xn--mnchen-3ya.example/",
      "https://example.com./",
      "https://example.com:/",
      "https://example.com/a\u0001b",
      `http://youtube.com:80/watch?v=${ID}`,
      `//youtube.com/watch?v=${ID}`,
      `http://youtube.com/x/../watch?v=${ID}`,
      `http://youtu.be/${ID}/extra`,
      `http://youtube.com/watch?v=${ID.slice(0, -1)}%51`,
      `youtube.com/watch?v=${ID}&t=1 0`,
      `http://youtube.com/watch?a%20b=1&v=${ID}`,
      // A Kelvin sign and a long s, which lower-casing can turn into k and s.
      `youtube.com/watch?\u212a=1&\u017f=2`,
      `http://youtu.be\u212a/${ID}`,
      "http\u017f://example.com/",
      "https://\u212aexample.com/",
    ],
    insecure
  ),
  ...field("highlight_links", [
    ["[]"],
    [sizedLink(16384 - printedEmpty.length)],
    ['[{"url":"https://a.example","label":"x","label":"y"}]'],
  ]),
  ...refuse("highlight_links", ":too-large", [
    sizedLink(16385 - printedEmpty.length),
    j(Array.from({ length: 20_000 }, () => ({ label: "", url: "" }))),
  ]),
  ...refuse("highlight_links", ":wrong-type", ["null", "{}", '"x"', "1"]),
  ...refuse("highlight_links", "[0]:wrong-type", [
    "[null]", '["x"]', "[[]]", "[{}]", '[{"label":"a"}]', '[{"url":""}]',
    '[{"label":"a","url":1}]', '[{"label":null,"url":""}]',
    '[{"label":"a","url":"","extra":"c"}]',
  ]),
  {
    field: "highlight_links",
    json: j([{ label: "", url: "https://ok.example" }, { label: "", url: "http://no.example" }]),
    code: "highlight_links[1].url:insecure-url",
  },
  {
    field: "highlight_links",
    json: '[{"label":"\\u0000","url":""}]',
    code: "highlight_links[0]:invalid-characters",
    sqlCode: "error",
  },
];

const design = (change, layout) => ({
  field: "design_settings",
  json: j({ ...DEFAULT_DESIGN, ...change, layout: { ...DEFAULT_DESIGN.layout, ...layout } }),
});
const badDesign = (code, change, layout) => ({
  ...design(change, layout),
  code: `design_settings${code}`,
});
const without = (key) => {
  const { [key]: _removed, ...rest } = DEFAULT_DESIGN;
  void _removed;
  return j(rest);
};

const designs = [
  design({}),
  design({ look: "editorial", palette: "clay", type: "warm", accent: "#A1B2C3" }, { cover: "stacked", mirror: true }),
  design({ photo: "duotone", intro: false }, { stats: "ledger", gallery: "folio", film: "reel" }),
  design({ order: FULL_ORDER, hidden: ["nil"] }),
  design({ look: "highlight" }, { cover: "sideline" }),
  design({ motion: "calm" }, { shade: false }),
  design({ motion: "off" }),
  { ...design({ accent: "#a1b2c3" }), normalized: true },
  { field: "design_settings", json: "{}", normalized: true },
  badDesign(".look:unknown-look", { look: "nope" }),
  badDesign(".look:unknown-look", { look: "" }),
  badDesign(".look:unknown-look", { look: "__proto__" }),
  badDesign(".look:not-a-string", { look: null }),
  badDesign(".palette:unknown-palette", { look: "editorial", palette: "cherry" }),
  badDesign(".type:unknown-type", { type: "warm" }),
  badDesign(".type:not-a-string", { type: ["blockbuster"] }),
  badDesign(".layout.cover:unknown-cover", {}, { cover: "stacked" }),
  badDesign(".layout.mirror:not-a-boolean", {}, { mirror: "true" }),
  badDesign(".layout.extra:unknown-key", {}, { extra: 1 }),
  badDesign(".accent:malformed-accent", { accent: "#FFF" }),
  badDesign(".accent:malformed-accent", { accent: "#FF0000; background: url(x)" }),
  badDesign(".accent:malformed-accent", { accent: "#FF0000\n" }),
  badDesign(".accent:malformed-accent", { accent: "red" }),
  badDesign(".intro:not-a-boolean", { intro: null }),
  badDesign(".order:not-an-array", { order: "film" }),
  badDesign(".order[1]:duplicate-section", { order: ["film", "film"] }),
  badDesign(".order:incomplete-order", { order: [] }),
  badDesign(".order:incomplete-order", { order: ["film", "details"] }),
  badDesign(".order:incomplete-order", { order: FULL_ORDER.slice(1) }),
  badDesign(".order[9]:duplicate-section", { order: [...FULL_ORDER, "film"] }),
  badDesign(".motion:unknown-motion", { motion: "" }),
  badDesign(".motion:unknown-motion", { motion: "Calm" }),
  badDesign(".motion:not-a-string", { motion: false }),
  badDesign(".motion:not-a-string", { motion: null }),
  badDesign(".layout.shade:not-a-boolean", {}, { shade: "false" }),
  badDesign(".layout.shade:not-a-boolean", {}, { shade: null }),
  badDesign(".layout.cover:unknown-cover", {}, { cover: "sideline" }),
  badDesign(".shade:unknown-key", { shade: true }),
  badDesign(".hidden[0]:unknown-section", { hidden: ["nope"] }),
  badDesign(".hidden[0]:unknown-section", { hidden: [["film"]] }),
  badDesign(".hidden[0]:unknown-section", { hidden: [null] }),
  badDesign(".hidden:not-an-array", { hidden: null }),
  badDesign(".extra:unknown-key", { extra: 1 }),
  badDesign(".layout.cover:unknown-key", { "layout.cover": "left" }),
  ...["look", "layout", "order", "hidden", "intro"].map((key) => ({
    field: "design_settings",
    json: without(key),
    code: "design_settings:incomplete",
  })),
  ...[DESIGN_BEFORE_07, { ...DESIGN_BEFORE_07, motion: "calm" }, { ...DEFAULT_DESIGN, layout: DESIGN_BEFORE_07.layout }].map((value) => ({
    field: "design_settings",
    json: j(value),
    code: "design_settings:incomplete",
    storedBefore07: true,
  })),
  { field: "design_settings", json: '{"look":"editorial"}', code: "design_settings:incomplete" },
  {
    field: "design_settings",
    json: j({ ...DEFAULT_DESIGN, layout: { cover: "" } }),
    code: "design_settings:incomplete",
  },
  {
    field: "design_settings",
    json: j({ ...DEFAULT_DESIGN, layout: [] }),
    code: "design_settings.layout:not-an-object",
  },
  ...refuse("design_settings", ":not-an-object", ["null", "[]", '"x"', "1"]),
  ...refuse("design_settings", ":too-large", [
    j({ x: "a".repeat(4096 - '{"x": ""}'.length) }),
    j({ hidden: Array.from({ length: 10_000 }, () => "film") }),
  ]),
  {
    field: "design_settings",
    json: j({ x: "a".repeat(4095 - '{"x": ""}'.length) }),
    code: "design_settings.x:unknown-key",
  },
];

const choices = [
  ...field("recruiting_status", [['"open"'], ['"not_open"'], ['"undecided"']]),
  ...refuse("recruiting_status", ":invalid-value", ['"maybe"', '""', '"Open"', "null", "true"]),
  ...field("nil_open", [["true"], ["false"]]),
  ...refuse("nil_open", ":wrong-type", ['"true"', "1", "null"]),
];

export const FIELD_CASES = [
  ...slug, ...text, ...bio, ...body, ...hero, ...paths, ...highlights, ...choices, ...designs,
];

/** Whole inputs that are not a usable object of allowed fields. */
export const INPUT_CASES = [
  ...["null", "1", '"x"', "true", "[]", '[{"bio":"x"}]'].map((json) => ({ json, code: ":wrong-type" })),
  ...["", " ", "{", "{'a':1}", "undefined", "NaN", '{"bio":1,}'].map((json) => ({
    json,
    code: ":invalid-json",
    sqlCode: "error",
  })),
  { json: '{"firstName":"x"}', code: "firstName:unknown-field" },
  { json: '{"__proto__":{"is_published":true}}', code: "__proto__:unknown-field" },
  { json: '{"toJSON":"x"}', code: "toJSON:unknown-field" },
  { json: '{"Slug":"abc"}', code: "Slug:unknown-field" },
  { json: '{"slug ":"abc"}', code: "slug :unknown-field" },
  { json: j({ ["x".repeat(10_000)]: 1 }), code: `${"x".repeat(64)}:unknown-field` },
];

/** What the suites of 01 to 06 send: the same draft with the design of before 07. */
export const BASE_BEFORE_07 = { ...BASE, design_settings: DESIGN_BEFORE_07 };
