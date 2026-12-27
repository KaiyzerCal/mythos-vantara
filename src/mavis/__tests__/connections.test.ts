import { describe, expect, it } from "vitest";
import { composioConnections, keyedConnections } from "../../../supabase/functions/_shared/connections";

describe("connections list", () => {
  it("tells a lapsed sign-in from one never made", () => {
    const rows = composioConnections(new Set(["gmail"]), ["notion"]);
    const state = (id: string) => rows.find((r) => r.id === id)?.state;
    expect([state("gmail"), state("notion"), state("airtable")]).toEqual(["ok", "fix", "setup"]);
  });

  it("names only the missing keys and never claims an untested key works", () => {
    const rows = keyedConnections((n) => n === "TWILIO_ACCOUNT_SID" || n === "HEYGEN_API_KEY");
    const twilio = rows.find((r) => r.id === "twilio")!;
    expect(twilio.state).toBe("setup");
    expect(twilio.steps).toContain("TWILIO_AUTH_TOKEN");
    expect(twilio.steps).not.toContain("TWILIO_ACCOUNT_SID");
    expect(rows.find((r) => r.id === "heygen")?.state).toBe("saved");
  });
});
