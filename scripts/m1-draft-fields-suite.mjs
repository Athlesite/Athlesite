/**
 * Holds db/m1/01_draft_field_validation.sql, as 03 and 07 correct it, to the same behavior as
 * src/lib/draft-fields.ts. The same checks run in two databases:
 *
 *  - m1-draft-fields-sql.test.mjs: PGlite, everywhere, with nothing to install;
 *  - m1-draft-fields-postgres.test.mjs: a real PostgreSQL 17 server, in CI.
 *
 * Neither is Supabase. See "What the tests do not show" in db/m1/README.md.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOOK_IDS, LOOK_OPTIONS, SECTION_KEYS } from "@/lib/design-settings";
import { applyDraftPatch, DRAFT_FIELD_NAMES, validateDraftFields } from "@/lib/draft-fields";
import { isAcceptableHighlightUrl } from "@/lib/highlight-url";
import { getYouTubeVideoId } from "@/lib/youtube";
import {
  BASE,
  DEFAULT_DESIGN,
  FIELD_CASES,
  INPUT_CASES,
  OWNER,
  PRIVILEGED_KEYS,
} from "../db/m1/draft-fields.cases.mjs";

// 01 is frozen; 03 (it reserves "studio-lab") and 07 (the design settings) are its forward-only corrections.
const SQL = ["01_draft_field_validation", "03_reserve_studio_lab_slug", "07_design_settings"].map((name) => readFileSync(`db/m1/${name}.sql`, "utf8")).join("\n");
const CONTEXT = { ownerUserId: OWNER };

/**
 * `open` starts an empty database, applies the SQL it is given, and returns
 * `query(select, parameters)`, `run(statement)` and `close()`.
 */
export function draftFieldSuite(open) {
  let db;
  before(async () => {
    // Supabase provides these roles; the file revokes from them.
    db = await open(`create role anon; create role authenticated; create role service_role;\n${SQL}`);
  });
  after(() => db?.close());

  /** Null when accepted, the problem when refused, `error` when the JSON cannot be read. */
  async function sql(json, { complete = true, owner = OWNER } = {}) {
    try {
      const { rows } = await db.query(
        "select private.draft_fields_violation($1::uuid, $2::text::jsonb, $3::boolean) as v",
        [owner, json, complete]
      );
      return rows[0].v;
    } catch (error) {
      // 22P02 malformed JSON, 22P05 a character PostgreSQL cannot store. Anything
      // else is a defect in the functions, not a refusal.
      assert.ok(["22P02", "22P05"].includes(error.code), `${error.code} ${error.message}`);
      return "error";
    }
  }

  const app = (json) => validateDraftFields(json, CONTEXT);
  const codes = (result) => result.violations.map((v) => `${v.field}:${v.code}`);

  /** A complete draft whose `name` is exactly the given JSON text. */
  function withField(name, json) {
    const { [name]: _replaced, ...rest } = BASE;
    void _replaced;
    return `${JSON.stringify(rest).slice(0, -1)},${JSON.stringify(name)}:${json}}`;
  }

  const brief = (text) => (text.length > 90 ? `${text.slice(0, 90)}… (${text.length})` : text);

  describe("environment", () => {
    test("PostgreSQL 17 and UTF-8, as production is configured", async () => {
      const { rows } = await db.query(
        "select current_setting('server_version_num')::int as version, current_setting('server_encoding') as encoding"
      );
      assert.equal(Math.floor(rows[0].version / 10_000), 17);
      assert.equal(rows[0].encoding, "UTF8");
    });
  });

  describe("the lists match the application's", () => {
    test("allowed fields", async () => {
      assert.deepEqual(Object.keys(BASE).sort(), [...DRAFT_FIELD_NAMES].sort());
      assert.equal(await sql(JSON.stringify(BASE)), null);
      for (const name of DRAFT_FIELD_NAMES) {
        const { [name]: _missing, ...rest } = BASE;
        void _missing;
        assert.equal(await sql(JSON.stringify(rest)), `${name}:missing-field`);
        assert.deepEqual(codes(app(JSON.stringify(rest))), [`${name}:missing-field`]);
      }
    });

    test("reserved usernames", async () => {
      const source = readFileSync("src/lib/athlete-profile.ts", "utf8");
      const list = /const\s+RESERVED_SLUGS\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/.exec(source);
      assert.ok(list);
      const names = [...list[1].matchAll(/^\s*"([^"]+)",?\s*$/gm)].map((m) => m[1]);
      assert.ok(names.length > 20);
      const { rows } = await db.query("select private.draft_reserved_slugs() as names");
      assert.deepEqual([...rows[0].names].sort(), [...names].sort());
      for (const name of names) {
        const json = withField("slug", JSON.stringify(name));
        assert.equal(await sql(json), "slug:reserved-slug");
        assert.deepEqual(codes(app(json)), ["slug:reserved-slug"]);
      }
    });

    test("looks and sections", async () => {
      const { rows } = await db.query("select private.draft_design_options() as options");
      assert.deepEqual(rows[0].options, { looks: LOOK_OPTIONS, sections: [...SECTION_KEYS] });
    });
  });

  describe("shared cases", () => {
    for (const [index, c] of FIELD_CASES.entries()) {
      test(`${index} ${c.field} ${brief(c.json)}`, async () => {
        const whole = withField(c.field, c.json);
        const partial = `{${JSON.stringify(c.field)}:${c.json}}`;
        const result = app(whole);
        // Autosave: what the editor checks as the athlete types. A design change may be
        // partial there, so design is compared as a whole value only.
        const edit = applyDraftPatch(BASE, partial, CONTEXT);
        assert.ok(edit.ok);

        if (c.code) {
          assert.equal(result.ok, false, "the application accepted it");
          assert.ok(codes(result).includes(c.code), codes(result).join());
          if (c.field !== "design_settings") {
            assert.equal(c.field in edit.changes, false, "the editor would send it");
          }
          // Only a value from before 07: the application writes it out in full, the database still takes it.
          const expected = c.storedBefore07 ? null : (c.sqlCode ?? c.code);
          assert.equal(await sql(whole), expected);
          assert.equal(await sql(partial, { complete: false }), expected);
          return;
        }

        assert.ok(result.ok, JSON.stringify(result.violations));
        const stored = result.value[c.field];
        if (c.field !== "design_settings") assert.deepEqual(edit.changes[c.field], stored);
        const sent = JSON.stringify({ [c.field]: stored });
        const expected = c.stricter ?? null;
        // What the application would send.
        assert.equal(await sql(JSON.stringify(result.value)), expected);
        assert.equal(await sql(sent, { complete: false }), expected);
        // What the athlete typed, sent around the application.
        if (c.normalized) assert.notEqual(await sql(whole), null);
        else assert.equal(await sql(whole), expected);
      });
    }

    for (const c of INPUT_CASES) {
      test(`input ${brief(c.json) || "(empty)"}`, async () => {
        const result = applyDraftPatch(BASE, c.json, CONTEXT);
        assert.equal(result.ok, false);
        assert.deepEqual(codes(result), [c.code]);
        assert.equal(await sql(c.json, { complete: false }), c.sqlCode ?? c.code);
        assert.notEqual(await sql(c.json), null);
      });
    }
  });

  describe("privileged fields", () => {
    for (const key of PRIVILEGED_KEYS) {
      test(key, async () => {
        for (const value of ["x", null, true]) {
          const expected = `${key}:forbidden-field`;
          const whole = JSON.stringify({ ...BASE, [key]: value });
          assert.deepEqual(codes(app(whole)), [expected]);
          assert.equal(await sql(whole), expected);
          assert.equal(await sql(JSON.stringify({ [key]: value }), { complete: false }), expected);
          assert.equal(
            await sql(JSON.stringify({ bio: "x", [key]: value }), { complete: false }),
            expected
          );
        }
      });
    }
  });

  describe("calls that should never happen are refused", () => {
    test("no owner, no mode, no fields", async () => {
      assert.equal(await sql("{}", { complete: false }), ":no-fields");
      assert.equal(await sql("{}"), "slug:missing-field");
      assert.equal(await sql(null), ":wrong-type");
      assert.equal(await sql(JSON.stringify(BASE), { owner: null }), ":missing-context");
      assert.equal(await sql(JSON.stringify(BASE), { complete: null }), ":missing-context");
    });

    test("every helper refuses NULL", async () => {
      const { rows } = await db.query(`
        select private.draft_highlight_url_ok(null) as url,
               private.draft_highlight_links_violation(null) as links,
               private.draft_section_list_violation('order', null) as sections,
               private.draft_design_settings_violation(null) as design,
               private.draft_field_violation('${OWNER}', 'bio', null) as value,
               private.draft_field_violation('${OWNER}', null, '""') as name,
               private.draft_field_violation(null, 'bio', '""') as owner,
               private.draft_field_violation('${OWNER}', 'nope', '""') as unknown
      `);
      const { url, ...rest } = rows[0];
      assert.equal(url, false);
      for (const [name, problem] of Object.entries(rest)) assert.ok(problem, name);
    });

    test("oversized input is refused before its fields are read", async () => {
      const json = JSON.stringify({ ...BASE, bio: "a".repeat(512 * 1024) });
      assert.equal(await sql(json), ":too-large");
      assert.deepEqual(codes(app(json)), [":too-large"]);
    });

    test("numbers with very many digits are refused", async () => {
      const digits = `0.${"1".repeat(10_000)}`;
      assert.equal(await sql(withField("hero_photo_position_x", digits)), "hero_photo_position_x:out-of-range");
      assert.equal(await sql(withField("height_in", "9".repeat(10_000))), "height_in:out-of-range");
    });
  });

  /** Runs a batch through one query, so thousands of values stay quick. */
  async function sqlAccepts(field, values) {
    const { rows } = await db.query(
      `select private.draft_field_violation('${OWNER}', $1, e.value) is null as ok
       from jsonb_array_elements($2::text::jsonb) with ordinality as e(value, position)
       order by e.position`,
      [field, JSON.stringify(values)]
    );
    assert.equal(rows.length, values.length);
    return rows.map((row) => row.ok);
  }

  const appAccepts = (field, value) => app(withField(field, JSON.stringify(value))).ok;

  describe("design settings, every choice against every look", () => {
    test("both sides give the same answer", async () => {
      const all = (kind) => LOOK_IDS.flatMap((look) => LOOK_OPTIONS[look][kind]);
      const values = LOOK_IDS.flatMap((look) => [
        ...["", "x", ...all("palettes")].map((palette) => ({ ...DEFAULT_DESIGN, look, palette })),
        ...["", "x", ...all("types")].map((type) => ({ ...DEFAULT_DESIGN, look, type })),
        ...["", "x", ...all("covers")].map((cover) => ({
          ...DEFAULT_DESIGN,
          look,
          layout: { ...DEFAULT_DESIGN.layout, cover },
        })),
      ]);
      const shared = ["", "color", "mono", "duotone", "spotlight", "ledger", "strip", "feature", "folio", "list", "reel", "x"];
      for (const choice of shared) {
        values.push({ ...DEFAULT_DESIGN, photo: choice });
        for (const key of ["stats", "gallery", "film"]) {
          values.push({ ...DEFAULT_DESIGN, layout: { ...DEFAULT_DESIGN.layout, [key]: choice } });
        }
      }
      for (const section of [...SECTION_KEYS, "x", "Film"]) {
        values.push({ ...DEFAULT_DESIGN, order: [section] }, { ...DEFAULT_DESIGN, hidden: [section] });
        // A complete order with one section left out, repeated, or replaced.
        const others = SECTION_KEYS.filter((key) => key !== section);
        values.push(
          { ...DEFAULT_DESIGN, order: others },
          { ...DEFAULT_DESIGN, order: [...others, section] },
          { ...DEFAULT_DESIGN, order: [...SECTION_KEYS, section] },
          { ...DEFAULT_DESIGN, order: [...others.slice(1), others[1], section] },
        );
      }
      for (const value of ["", "full", "calm", "off", "Calm", "x", null, true, 1, [], {}]) {
        values.push({ ...DEFAULT_DESIGN, motion: value }, { ...DEFAULT_DESIGN, layout: { ...DEFAULT_DESIGN.layout, shade: value } });
      }
      values.push({ ...DEFAULT_DESIGN, layout: { ...DEFAULT_DESIGN.layout, shade: false } }, { ...DEFAULT_DESIGN, order: [] });
      const database = await sqlAccepts("design_settings", values);
      const application = values.map((value) => appAccepts("design_settings", value));
      assert.deepEqual(database, application);
      assert.ok(application.includes(true) && application.includes(false));
    });
  });

  describe("generated highlight URLs", () => {
    /** Fixed seed, so a failure can be repeated. */
    function generator(seed) {
      let state = seed;
      return (limit) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.floor((state / 2 ** 32) * limit);
      };
    }

    const ID = "dQw4w9WgXcQ";
    const PIECES = [
      "https://", "http://", "HTTPS://", "https:", "//", "/", "javascript:", "www.", "m.",
      "youtube.com", "youtu.be", "YouTube.com", "example.com", "evil.example", "xn--", "a--b",
      "/watch?", "/watch", "/embed/", "/shorts/", "v=", "V=", "v", "%76=", "&", "?", "#", "=", "+",
      ID, `v=${ID}`, "x", "0", "0x1", "1.2.3.4", "999", ":", ":80", ":65536", "@", "%", "%2e", "..", ".",
      "\\", " ", "\t", "\n", "\u0001", "\u0085", "\u00a0", "\u00ad", "\u200b", "\u200d", "\u2028",
      "\ufeff", "。", "ß", "é", "🏟", "[", "]", "<", "|", "^", "_", "-", "'", '"',
    ];
    const STARTS = [
      "", "https://", "https://example.com", "https://www.youtube.com", "youtube.com",
      "http://youtu.be/", `http://youtube.com/watch?v=${ID}`, "youtube.com/watch?",
    ];

    /**
     * Three separate questions about one address: the editor's rule, the database's
     * rule, and whether the profile page can use what both accept.
     */
    function compare(url, database) {
      const shown = JSON.stringify(url);
      assert.equal(isAcceptableHighlightUrl(url), database, `application and database differ: ${shown}`);
      if (!database || url === "") return;
      // An https address must be one a browser can open. Anything else is only safe
      // because the page embeds it and never uses it as a link.
      if (/^https:/i.test(url)) assert.ok(URL.canParse(url), `not a working address: ${shown}`);
      else assert.ok(getYouTubeVideoId(url), `would become a link: ${shown}`);
    }

    test("the application and the database always agree", async () => {
      const next = generator(20261213);
      const urls = new Set();
      while (urls.size < 20_000) {
        let url = STARTS[next(STARTS.length)];
        for (let count = next(6); count >= 0; count -= 1) url += PIECES[next(PIECES.length)];
        urls.add(url);
      }
      const values = [...urls].map((url) => [{ label: "", url }]);
      const database = await sqlAccepts("highlight_links", values);

      const urlList = [...urls];
      for (const [index, url] of urlList.entries()) compare(url, database[index]);

      const accepted = urlList.filter((_, index) => database[index]);
      const embeds = accepted.filter((url) => !/^https:/i.test(url));
      assert.ok(accepted.length > 500, `only ${accepted.length} accepted: the check proves little`);
      assert.ok(embeds.length > 50, `only ${embeds.length} YouTube forms accepted`);
    });

    test("they agree on every character", async () => {
      const characters = [];
      for (let code = 1; code <= 0xffff; code += 1) {
        if (code >= 0xd800 && code <= 0xdfff) continue;
        characters.push(String.fromCharCode(code));
      }
      const places = [
        (c) => `https://example.com/a${c}b`,
        (c) => `https://exa${c}mple.com/`,
        (c) => `${c}outube.com/watch?v=${ID}`,
        (c) => `youtube.com/watch?${c}=x&v=${ID}`,
      ];
      for (const place of places) {
        for (let start = 0; start < characters.length; start += 8192) {
          const batch = characters.slice(start, start + 8192).map(place);
          const database = await sqlAccepts(
            "highlight_links",
            batch.map((url) => [{ label: "", url }])
          );
          for (const [index, url] of batch.entries()) compare(url, database[index]);
        }
      }
    });
  });

  test("the rules contain no invisible or look-alike characters", () => {
    // Comments may use dashes and box lines; the rules themselves must be plain ASCII.
    for (const path of ["db/m1/01_draft_field_validation.sql", "src/lib/highlight-url.ts"]) {
      for (const [index, line] of readFileSync(path, "utf8").split(/\r?\n/).entries()) {
        if (/^\s*(--|\/?\*)/.test(line)) continue;
        assert.ok(/^[ -~]*$/.test(line), `${path}:${index + 1}`);
      }
    }
  });

  describe("what the file creates", () => {
    const FUNCTIONS = [
      "draft_design_options",
      "draft_design_settings_violation",
      "draft_field_violation",
      "draft_fields_violation",
      "draft_highlight_links_violation",
      "draft_highlight_url_ok",
      "draft_reserved_slugs",
      "draft_section_list_violation",
      // From 07. In a real run 04 creates it first.
      "section_is_hidden",
    ];

    test("nine functions and nothing else", async () => {
      const { rows } = await db.query(`
        select
          (select array_agg(p.proname::text order by p.proname::text collate "C")
           from pg_proc p where p.pronamespace = 'private'::regnamespace) as functions,
          (select count(*)::int from pg_class c
           where c.relnamespace in ('private'::regnamespace, 'public'::regnamespace)) as relations,
          (select count(*)::int from pg_proc p
           where p.pronamespace = 'public'::regnamespace) as public_functions,
          (select count(*)::int from pg_policy) as policies,
          (select count(*)::int from pg_trigger) as triggers
      `);
      assert.deepEqual(rows[0], {
        functions: FUNCTIONS,
        relations: 0,
        public_functions: 0,
        policies: 0,
        triggers: 0,
      });
    });

    test("each runs as its caller, with an empty search path, and changes nothing", async () => {
      const { rows } = await db.query(`
        select proname, prosecdef, provolatile, proconfig
        from pg_proc where pronamespace = 'private'::regnamespace
      `);
      for (const row of rows) {
        assert.equal(row.prosecdef, false, row.proname);
        assert.equal(row.provolatile, "i", row.proname);
        assert.deepEqual(row.proconfig, ['search_path=""'], row.proname);
      }
    });

    test("a client role that tries is refused", async () => {
      for (const role of ["anon", "authenticated", "service_role"]) {
        await db.run(`set role ${role}`);
        try {
          await assert.rejects(
            db.query("select private.draft_reserved_slugs() as names"),
            { code: "42501" },
            role
          );
        } finally {
          await db.run("reset role");
        }
      }
    });

    test("only the owner may execute them", async () => {
      const { rows } = await db.query(`
        select p.proname, r.role,
               has_schema_privilege(r.role, 'private', 'usage') as usage,
               has_function_privilege(r.role, p.oid, 'execute') as execute
        from pg_proc p
        cross join unnest(array['anon', 'authenticated', 'service_role']) as r(role)
        where p.pronamespace = 'private'::regnamespace
      `);
      assert.equal(rows.length, FUNCTIONS.length * 3);
      for (const row of rows) {
        assert.equal(row.usage, false, `${row.role} ${row.proname}`);
        assert.equal(row.execute, false, `${row.role} ${row.proname}`);
      }
    });
  });
}
