import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const upsert = vi.fn(async (..._a: unknown[]) => ({ error: null as null | Error }));
const del = vi.fn();
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => ({
    select: () => ({ eq: async () => ({ data: [{ action_type: "create_drive_file", tier: "approve" }] }) }),
    upsert: (...a: unknown[]) => upsert(...a),
    delete: () => ({ eq: () => ({ eq: async () => { del(); return { error: null as null | Error }; } }) }),
  }) },
}));

import { AutonomyLevels } from "@/components/AutonomyLevels";

describe("AutonomyLevels", () => {
  it("shows defaults and saved overrides, and saves a change", async () => {
    render(<AutonomyLevels userId="u1" />);
    fireEvent.click(screen.getByText("Autonomy levels"));
    const email = await screen.findByLabelText("Send an email") as HTMLSelectElement;
    expect(email.value).toBe("approve");                                   // outward action starts on ask-first
    expect((screen.getByLabelText("Create a Drive file") as HTMLSelectElement).value).toBe("approve"); // saved override beats the queue default
    fireEvent.change(screen.getByLabelText("Add a Google Task"), { target: { value: "auto" } });
    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
    expect((upsert.mock.calls[0][0] as { action_type: string; tier: string })).toMatchObject({ action_type: "create_google_task", tier: "auto" });
  });
  it("asks before letting an outward action run without approval, and does nothing if you decline", async () => {
    upsert.mockClear();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AutonomyLevels userId="u1" />);
    fireEvent.click(screen.getByText("Autonomy levels"));
    fireEvent.change(await screen.findByLabelText("Send an email"), { target: { value: "auto" } });
    expect(window.confirm).toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });
});
