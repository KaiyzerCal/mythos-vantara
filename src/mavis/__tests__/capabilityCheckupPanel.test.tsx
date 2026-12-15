import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const note = "# x\n\n```json\n" + JSON.stringify({
  at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  results: [
    { key: "voice_realtime", label: "Realtime voice", category: "Voice", status: "broken", detail: "configured model is NOT offered to this key" },
    { key: "anthropic", label: "Anthropic Claude", category: "AI providers", status: "verified", detail: "key accepted" },
    { key: "slack", label: "Slack", category: "Communication", status: "unconfigured", detail: "no SLACK_BOT_TOKEN set" },
    { key: "resend", label: "Resend email", category: "Communication", status: "unproven", detail: "key present" },
  ],
}) + "\n```";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { content: note, updated_at: "x" }, error: null }) }) }) }) }) },
}));

import { CapabilityCheckupPanel } from "@/components/CapabilityCheckupPanel";

describe("CapabilityCheckupPanel", () => {
  it("shows the counts, the age and each item with its status", async () => {
    render(<CapabilityCheckupPanel />);
    await waitFor(() => expect(screen.getByText("Realtime voice")).toBeTruthy());
    expect(screen.getByText(/ran 2d ago/)).toBeTruthy();
    expect(screen.getByText("1 broken")).toBeTruthy();
    expect(screen.getByText("1 works")).toBeTruthy();
    expect(screen.getByText("no SLACK_BOT_TOKEN set")).toBeTruthy();
    expect(screen.getByText("Slack")).toBeTruthy();
  });
});
