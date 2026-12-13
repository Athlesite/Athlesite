import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createEmptyAthleteProfile, type AthleteProfileData } from "@/lib/athlete-profile";
import { createDefaultDesignSettings } from "@/lib/design-settings";
import {
  changedSnapshotFields,
  classifyDraftSave,
  hasUnpublishedChanges,
  reconcileDraftSave,
  type ProfileSnapshot,
} from "@/lib/profile-draft";

function snapshot(
  profile: Partial<AthleteProfileData> = {},
  rest: Partial<Omit<ProfileSnapshot, "profile">> = {}
): ProfileSnapshot {
  return {
    profile: { ...createEmptyAthleteProfile(), firstName: "Test", ...profile },
    designSettings: createDefaultDesignSettings(),
    heroPhotoPath: null,
    heroPhotoSha256: null,
    profilePhotoPath: null,
    ...rest,
  };
}

describe("comparing draft and published", () => {
  test("separately built equal snapshots have no changes", () => {
    assert.deepEqual(changedSnapshotFields(snapshot(), snapshot()), []);
    assert.equal(hasUnpublishedChanges(snapshot(), snapshot()), false);
  });

  test("every profile field is compared", () => {
    const base = snapshot();
    for (const field of Object.keys(createEmptyAthleteProfile()) as (keyof AthleteProfileData)[]) {
      const altered = {
        ...base,
        profile: { ...base.profile, [field]: "something else" },
      } as ProfileSnapshot;
      assert.deepEqual(changedSnapshotFields(altered, base), [field]);
    }
  });

  test("nested values compare by value, not identity or key order", () => {
    const social = createEmptyAthleteProfile().social;
    const reordered = Object.fromEntries(Object.entries(social).reverse()) as typeof social;
    const link = { label: "Film", url: "https://example.com" };

    assert.deepEqual(
      changedSnapshotFields(
        snapshot({ social: reordered, highlightLinks: [{ url: link.url, label: link.label }] }),
        snapshot({ social, highlightLinks: [link] })
      ),
      []
    );
    assert.deepEqual(
      changedSnapshotFields(
        snapshot({ social: { ...social, hudl: "x" } }),
        snapshot({ social })
      ),
      ["social"]
    );
  });

  test("highlight order matters", () => {
    const a = { label: "A", url: "https://example.com/a" };
    const b = { label: "B", url: "https://example.com/b" };
    assert.deepEqual(
      changedSnapshotFields(snapshot({ highlightLinks: [a, b] }), snapshot({ highlightLinks: [b, a] })),
      ["highlightLinks"]
    );
  });

  test("design and media changes are reported", () => {
    const changed = snapshot(
      {},
      {
        designSettings: { ...createDefaultDesignSettings(), intro: false },
        heroPhotoPath: "owner/hero/new.jpg",
        profilePhotoPath: "owner/profile/new.jpg",
      }
    );
    assert.deepEqual(changedSnapshotFields(changed, snapshot()), [
      "designSettings",
      "heroPhotoPath",
      "profilePhotoPath",
    ]);
  });

  test("new bytes at the same hero path are something to publish", () => {
    const path = "owner/hero/a.jpg";
    const published = snapshot({}, { heroPhotoPath: path, heroPhotoSha256: "aa" });
    const same = snapshot({}, { heroPhotoPath: path, heroPhotoSha256: "aa" });
    const replaced = snapshot({}, { heroPhotoPath: path, heroPhotoSha256: "bb" });
    const unread = snapshot({}, { heroPhotoPath: path, heroPhotoSha256: null });

    assert.equal(hasUnpublishedChanges(same, published), false);
    assert.equal(hasUnpublishedChanges(replaced, published), true);
    assert.equal(hasUnpublishedChanges(unread, published), true);
    assert.equal(hasUnpublishedChanges(same, { ...published, heroPhotoSha256: null }), true);
  });

  test("a profile photo change alone is not something to publish", () => {
    const draft = snapshot({}, { profilePhotoPath: "owner/profile/new.jpg" });
    assert.deepEqual(changedSnapshotFields(draft, snapshot()), ["profilePhotoPath"]);
    assert.equal(hasUnpublishedChanges(draft, snapshot()), false);
  });

  test("an unpublished profile always has something to publish", () => {
    assert.equal(hasUnpublishedChanges(snapshot(), null), true);
  });
});

describe("classifying a draft save", () => {
  test("the next revision is a save", () => {
    assert.deepEqual(classifyDraftSave(3, { kind: "row", revision: 4 }), {
      status: "saved",
      revision: 4,
    });
  });

  test("any other revision is not trusted", () => {
    for (const revision of [3, 5, Number.NaN]) {
      assert.deepEqual(classifyDraftSave(3, { kind: "row", revision }), { status: "unknown" });
    }
  });

  test("only the conflict code is a conflict", () => {
    assert.deepEqual(classifyDraftSave(3, { kind: "error", code: "PT409" }), {
      status: "conflict",
    });
    for (const code of ["08006", "57014", undefined]) {
      assert.deepEqual(classifyDraftSave(3, { kind: "error", code }), { status: "unknown" });
    }
  });

  test("a definite refusal is reported as rejected, so it is not retried", () => {
    for (const code of ["23505", "23514", "42501"]) {
      assert.deepEqual(classifyDraftSave(3, { kind: "error", code }), {
        status: "rejected",
        code,
      });
    }
  });

  test("zero rows is not reported as a conflict", () => {
    assert.deepEqual(classifyDraftSave(3, { kind: "no-row" }), { status: "not-applied" });
  });

  test("a lost response is unknown", () => {
    assert.deepEqual(classifyDraftSave(3, { kind: "no-response" }), { status: "unknown" });
  });
});

describe("reconciling against a fresh read", () => {
  const sent = { expectedRevision: 3, snapshot: snapshot({ bio: "mine" }) };

  test("an unmoved draft can be retried", () => {
    assert.deepEqual(reconcileDraftSave(sent, { revision: 3, snapshot: snapshot() }), {
      status: "retry",
    });
  });

  test("a moved draft holding what was sent counts as saved", () => {
    assert.deepEqual(reconcileDraftSave(sent, { revision: 5, snapshot: sent.snapshot }), {
      status: "saved",
      revision: 5,
    });
  });

  test("a moved draft holding something else is a conflict", () => {
    assert.deepEqual(reconcileDraftSave(sent, { revision: 4, snapshot: snapshot({ bio: "theirs" }) }), {
      status: "conflict",
    });
  });
});
