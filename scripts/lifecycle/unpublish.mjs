/**
 * The deletion tool's unpublish step.
 *
 * Uses `unpublish_own_profile()`, the one write that needs no participation state. A direct PATCH
 * of `athlete_profiles` is gated by the Phase 1b retention policy, so for an owner without approved
 * participation it matched no rows and the deletion could not proceed.
 *
 * The RPC takes no argument: it acts on whoever holds the token. A PATCH filtered on the bound uid
 * could not touch another account's row, so that guarantee is restored here by proving the token's
 * identity BEFORE calling.
 */

/**
 * @param {{ api: Function, token: string | null | undefined, uid: string }} deps
 * @returns {Promise<{ ok: boolean, status: number | null }>} `ok` only when the owner's own row is
 *   read back as unpublished.
 */
export async function unpublishOwnProfile({ api, token, uid }) {
  // Without a token `api` would send the publishable key, which is not an identity.
  if (!token || !uid) return { ok: false, status: null };

  const who = await api("/auth/v1/user", { token });
  if (who.status !== 200 || !who.parsed || who.json?.id !== uid) {
    return { ok: false, status: who.status };
  }

  const rpc = await api("/rest/v1/rpc/unpublish_own_profile", { token, method: "POST", body: {} });
  // `false` means no row existed to update; the caller only asks when it has just read one.
  if (rpc.status !== 200 || !rpc.parsed || rpc.json !== true) {
    return { ok: false, status: rpc.status };
  }

  const read = await api(
    `/rest/v1/athlete_profiles?select=owner_user_id,is_published&owner_user_id=eq.${uid}`,
    { token }
  );
  const verified =
    read.status === 200 &&
    read.parsed &&
    Array.isArray(read.json) &&
    read.json.length === 1 &&
    read.json[0].owner_user_id === uid &&
    read.json[0].is_published === false;

  return { ok: verified, status: read.status };
}
