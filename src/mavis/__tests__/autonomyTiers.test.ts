import { describe, it, expect } from "vitest";
import { resolveTier, avatarPostNeedsApproval, airtableWriteType, DEFAULT_TIERS, OUTWARD_ACTIONS, isTier } from "../../../supabase/functions/_shared/autonomyTiers";

describe("autonomy ladder", () => {
  it("keeps internal writes automatic and every outward action on approve by default", () => {
    expect(resolveTier("create_task")).toBe("auto");
    expect(resolveTier("create_drive_file")).toBe("queue");
    for (const a of OUTWARD_ACTIONS) expect(DEFAULT_TIERS[a]).toBe("approve");
  });
  it("treats anything unknown as approve, so a new kind of outward action is never silent", () => {
    expect(resolveTier("something_new_and_scary")).toBe("approve");
  });
  it("uses your override when it is a valid tier, and ignores a garbage one", () => {
    expect(resolveTier("draft_email", "auto")).toBe("auto");
    expect(resolveTier("create_task", "approve")).toBe("approve");
    expect(resolveTier("draft_email", "yolo")).toBe("approve");
    expect(isTier("queue")).toBe(true);
    expect(isTier("")).toBe(false);
  });
  it("needs approval for a public avatar post unless you explicitly set auto, with the specific setting beating the general one", () => {
    expect(avatarPostNeedsApproval([])).toBe(true);
    expect(avatarPostNeedsApproval([{ action_type: "post_social", tier: "auto" }])).toBe(false);
    expect(avatarPostNeedsApproval([{ action_type: "post_social", tier: "auto" }, { action_type: "avatar_social_post", tier: "approve" }])).toBe(true);
    expect(avatarPostNeedsApproval([{ action_type: "avatar_social_post", tier: "queue" }])).toBe(true);
    expect(avatarPostNeedsApproval([{ action_type: "avatar_social_post", tier: "nonsense" }])).toBe(true);
  });
  it("tiers Airtable writes by how much they can hurt, and lets reads through", () => {
    expect(airtableWriteType("list_records")).toBeNull();
    expect(airtableWriteType("search_records")).toBeNull();
    expect(airtableWriteType("create_record")).toBe("airtable_create_record");
    expect(resolveTier("airtable_create_record")).toBe("auto");
    expect(resolveTier("airtable_update_record")).toBe("queue");
    expect(resolveTier(airtableWriteType("delete_record") as string)).toBe("approve");
    expect(airtableWriteType(undefined)).toBeNull();
  });
});
