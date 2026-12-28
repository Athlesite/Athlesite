/**
 * "Whose token is this?", asked of the Auth server directly. Apart from draft-backend.ts, which only a browser may load, because the
 * Studio's render route asks the same question on the server.
 */

import { getSupabasePublishableKey, getSupabaseUrl } from "@/lib/supabase/env";
import { AUTH_API_VERSION, authNetworkFailure, classifyAuthUserAnswer, type AuthBody, type AuthCheck } from "@/lib/draft-boundary";

const withoutTrailingSlashes = (url: string) => url.replace(/\/+$/, "");

/** Checks one access token with the Auth server. The answer comes back classified (draft-boundary.ts). */
export type TokenCheck = { check(token: string): Promise<AuthCheck> };

/**
 * Checks a token by asking the Auth server's `/user` endpoint directly, with only the public key and that token
 * (B2 reviews 13 and 14):
 *   - the browser's Auth client, asked to check a token whose session has ended, removes the browser's CURRENT stored
 *     session and broadcasts a sign-out, so a late check of A's token could sign B out. This holds no session, writes
 *     nothing and tells no other tab;
 *   - auth-js returns an answer it cannot parse as the same error as a network failure, which kept the stored-session
 *     hint and the draft shown. Here the answer is classified by draft-boundary.ts `classifyAuthUserAnswer`, by the
 *     documented error code first and the status second (B2-S1).
 * The API-version header makes error bodies carry the documented `code`; `no-store` keeps any cache out of it; no
 * credentials (cookies) are sent: the token is the only authority. A failure to get any answer (network, CORS, a
 * blocked endpoint) is "unavailable", which can never establish or restore an account.
 */
export function directTokenCheck(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  url: string = getSupabaseUrl(),
  key: string = getSupabasePublishableKey()
): TokenCheck {
  return {
    async check(token) {
      let response: Response;
      try {
        response = await fetcher(`${withoutTrailingSlashes(url)}/auth/v1/user`, {
          headers: { apikey: key, Authorization: `Bearer ${token}`, "X-Supabase-Api-Version": AUTH_API_VERSION },
          cache: "no-store",
          credentials: "omit",
          // A redirect is no answer from this endpoint: `fetch` would follow it and classify the destination's reply as
          // if the Auth server had given it. With "error" the request is refused, which is "no answer" below, so a
          // redirect can never authenticate anyone (final corrective pass, finding 2).
          redirect: "error",
        });
      } catch {
        return authNetworkFailure();
      }
      // 401, 403 and 5xx are decided by their status, before any body: a body that stalls after the headers must not
      // turn a refusal into "no answer" with the stored session as a hint (B2-S1 review 2; 1e2b343 did not wait either).
      const status = response.status;
      if (status === 401 || status === 403 || (status >= 500 && status <= 599)) {
        void response.body?.cancel().catch(() => undefined);
        return classifyAuthUserAnswer(status, { readable: false });
      }
      let body: AuthBody;
      try {
        body = { readable: true, value: await response.json() };
      } catch {
        body = { readable: false };
      }
      return classifyAuthUserAnswer(status, body, response.headers.get("x-supabase-api-version"));
    },
  };
}
