/**
 * The app's publishing: CLOSED. Nothing here can publish, by construction: there is no request in it that asks to. The athlete can
 * still review what visitors would see, and take down a page that is up. Opening it needs the accepted publisher and the founders'
 * decision (docs/proposals/studio-pilot-integration.md); it is not a setting.
 */

import type { MediaTransport } from "@/lib/draft-media";
import { ownPage, sender } from "@/studio/own-page";
import type { PublishPort } from "@/studio/shell/publishing";

export const PUBLISHING_CLOSED = "Publishing isn’t open yet. Your draft is saved and private.";

export function closedPublishPort(transport: MediaTransport, ownerId: () => Promise<string | null>): PublishPort {
  return {
    closed: PUBLISHING_CLOSED,
    ...ownPage(sender(transport), ownerId),
    publish: async () => ({ kind: "refused", why: "off" }),
    check: async () => ({ kind: "refused", why: "off" }),
    address: (slug) => `/${encodeURIComponent(slug)}`,
  };
}
