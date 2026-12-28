# How long published photo copies are kept: options for the founders

**Not decided. Nothing here is policy, and cleanup is off.** What is built can tell the cases apart and refuses to be switched on until each has
a time. This covers the public copies only. Nothing cleans up private draft photos yet.

## The three cases

The database decides by what the athlete's page is **now**, not by what it was when the photo was replaced
(`private.media_kind`, `db/m1/09_photo_cleanup.sql`).

| Case | When | Setting |
| --- | --- | --- |
| Replaced | The page is up and shows another photo, or none | `keep_replaced` |
| Unpublished | The page is down, and the athlete may still use Athlesite | `keep_unpublished` |
| Withdrawn | The account is gone or being deleted, or the invitation or participation ended | `keep_withdrawn` |

Copies left by a publish that failed count the same way, by what the page is.

When an account moves to "withdrawn", its earlier replaced photos lose their waiting time as well.

## Provisional founder preference

Recorded as a starting point. **Neither founder has approved it as policy**, and Terms and Privacy text would have to match it.

| Case | Preference |
| --- | --- |
| Replaced, and referenced by nothing | Up to 30 days, so it can be recovered |
| Unpublished | Public access ends promptly |
| Withdrawn or deleted | No automatic 30 days during which a public link still works |

## Where that conflicts with what exists

1. **Thirty days in the public bucket means thirty days of possible public access.** A link that was signed before keeps working until it expires,
   and only deleting the photo ends it earlier. Section 8 of the M1 specification therefore removes copies right after every publish and
   unpublish. A long `keep_replaced` changes that approved rule.
2. **Nothing can recover a photo from there.** No function brings back a replaced copy, on purpose: a record that ended stays ended. The time would
   cost exposure and give nothing back.
3. **"Promptly" needs a schedule.** Unpublishing stops new links at once. Old links end when they expire (the app signs for an hour today) or when cleanup next runs. The program runs once
   when it is started, and nothing starts it yet.
4. **Deletion may not finish early.** Section 9 closes a deletion only when no photo is left and no late upload can arrive. That bound is not known
   (gate H4), and `close_account_deletion` does not exist. Cleanup removes the photo and leaves the record open until then.
5. **Minors.** The decision of 2026-10-06 leaves the time after a guardian's revocation to legal review. None of these settings answers it.

## Suggested way to have both

Keep recovery **private**: remove the public copy promptly in all three cases, and hold the private original for up to 30 days after it is replaced.
That fits sections 8 and 9 as they stand, and deletion still removes everything under the account. It needs cleanup and recovery for private
draft photos, which are not built.

## To decide

1. The three times.
2. Whether recovery uses the private original, as suggested, or the public copy.
3. How often cleanup runs, and who is told when it leaves something unsettled.
4. The wording in Terms and Privacy.
