import { describe, it, expect } from "vitest";
import { classifyComposioSlug } from "../../../supabase/functions/_shared/composioVerbs";

describe("classifyComposioSlug", () => {
  it("lets read-only tools run and asks about anything that changes or sends", () => {
    expect(classifyComposioSlug("GMAIL_FETCH_EMAILS")).toBe("AUTO");
    expect(classifyComposioSlug("GOOGLEDRIVE_FIND_FILE")).toBe("AUTO");
    expect(classifyComposioSlug("GMAIL_SEND_EMAIL")).toBe("CONFIRM");
    expect(classifyComposioSlug("GITHUB_CREATE_ISSUE")).toBe("CONFIRM");
    expect(classifyComposioSlug("GOOGLEDRIVE_GOOGLE_DRIVE_DELETE_FOLDER_OR_FILE_ACTION")).toBe("CONFIRM");
  });
  it("lets a mutating verb win over a read verb, and treats unknown shapes as confirm", () => {
    expect(classifyComposioSlug("SLACK_FIND_AND_SEND_MESSAGE")).toBe("CONFIRM");
    expect(classifyComposioSlug("WEIRD_THING")).toBe("CONFIRM");
    expect(classifyComposioSlug(undefined)).toBe("CONFIRM");
  });
});
