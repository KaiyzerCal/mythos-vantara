import { describe, expect, it } from "vitest";
import { alertText, arrivedSince, parsePicks } from "../../../supabase/functions/_shared/emailTrigger";

const mail = (id: string, date: string, is_unread = true) => ({ id, from: `${id}@x.com`, subject: id, snippet: "", date, is_unread });

describe("email trigger", () => {
  it("looks only at unread mail that arrived after the last check", () => {
    const got = arrivedSince([mail("old", "2026-12-27T10:00:00Z"), mail("new", "2026-12-27T12:00:00Z"), mail("read", "2026-12-27T12:00:00Z", false)], new Date("2026-12-27T11:00:00Z"));
    expect(got.map((e) => e.id)).toEqual(["new"]);
  });

  it("ignores picks that point at no email and replies that are not JSON", () => {
    const emails = [mail("a", "")];
    expect(parsePicks('```json\n[{"n":1,"why":"client"},{"n":9,"why":"x"}]\n```', emails).map((p) => p.email.id)).toEqual(["a"]);
    expect(parsePicks("none", emails)).toEqual([]);
    expect(alertText(parsePicks('[{"n":1,"why":"client"}]', emails))).toContain("Why: client");
  });
});
