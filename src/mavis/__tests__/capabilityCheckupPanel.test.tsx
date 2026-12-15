import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const note = "# x\n\n```json\n" + JSON.stringify({
  at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  results: [
    { key: "voice_realtime", label: "Realtime voice", category: "Voice", status: "broken", detail: "configured model is NOT offered to this key" },
    { key: "anthropic", label: "Anthropic Claude", category: "AI providers", status: "verified", detail: "key accepted" },
    { key: "slack", label: "Slack", category: "Communication", status: "unconfigured", detail: "no SLACK_BOT_TOKEN set" },
    { key: "resend", label: "Resend email", category: "Communication", status: "unproven", detail: "key present" },
  ],
}) + "\n```";

const authValue = { user: { id: "u1" } };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => authValue }));
const invoke = vi.fn(async (..._a: unknown[]) => ({ data: { results: [{ success: true, data: { reused: false } }] }, error: null as null | Error }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { content: note, updated_at: "x" }, error: null as null | Error }) }) }) }) }),
    auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
  },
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

  it("Run now asks the backend to run the checkup, then reloads", async () => {
    render(<CapabilityCheckupPanel />);
    await waitFor(() => expect(screen.getByText("Realtime voice")).toBeTruthy());
    fireEvent.click(screen.getByText("Run now"));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { actions: Array<{ type: string }> } }];
    expect(fn).toBe("mavis-actions");
    expect(opts.body.actions[0].type).toBe("run_capability_checkup");
    await waitFor(() => expect(screen.getByText("Run now")).toBeTruthy());
  });
});
