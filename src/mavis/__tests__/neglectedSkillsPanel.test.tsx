import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

const invoke = vi.fn(async (..._a: unknown[]) => ({ data: { results: [{ success: true, data: { created: [{ title: "Train Haki" }], deduped: [] } }] }, error: null as null | Error }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) }, functions: { invoke: (...a: unknown[]) => invoke(...a) } },
}));

import { NeglectedSkillsPanel } from "@/components/NeglectedSkillsPanel";

const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
const skills = [
  { id: "h", name: "Haki", category: "Combat", tier: 4, proficiency: 80, unlocked: true, parent_skill_id: null as string | null, last_trained_at: old, description: "Willpower. Real-world training: a daily discipline you keep no matter what." },
  { id: "w", name: "Writing", category: "Creative", tier: 3, proficiency: 40, unlocked: true, parent_skill_id: null as string | null, last_trained_at: old, description: "Write well." },
];

describe("NeglectedSkillsPanel proposals", () => {
  it("proposes quests, lets one be unticked, and creates the rest in one bulk call without the internal skill id", async () => {
    const onCreated = vi.fn();
    render(<NeglectedSkillsPanel skills={skills} quests={[]} onCreated={onCreated} />);
    fireEvent.click(screen.getByText(/Neglected skills/));
    fireEvent.click(await screen.findByText(/Propose quests/));
    expect(await screen.findByText("Train Haki")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("checkbox")[1]); // untick the second
    fireEvent.click(screen.getByText(/Create 1 quest/));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { actions: Array<{ type: string; params: { quests: Array<Record<string, unknown>> } }> } }];
    expect(fn).toBe("mavis-actions");
    const a = opts.body.actions[0];
    expect(a.type).toBe("create_quests_bulk");
    expect(a.params.quests).toHaveLength(1);
    expect(a.params.quests[0].title).toBe("Train Haki");
    expect(a.params.quests[0].skill_id).toBeUndefined();
    expect(a.params.quests[0].linked_skill_names).toEqual(["Haki"]);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it("Train skill: tapping a neglected skill shows what trains it and creates one quest for it in one tap", async () => {
    invoke.mockClear();
    const onCreated = vi.fn();
    render(<NeglectedSkillsPanel skills={skills} quests={[]} onCreated={onCreated} />);
    fireEvent.click(screen.getByText(/Neglected skills/));
    fireEvent.click(await screen.findByText(/Haki · 80%/));
    expect(await screen.findByText(/Trains by: a daily discipline you keep no matter what/)).toBeTruthy();
    fireEvent.click(screen.getByText("Train skill"));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { actions: Array<{ type: string; params: { quests: Array<Record<string, unknown>> } }> } }];
    expect(fn).toBe("mavis-actions");
    expect(opts.body.actions[0].type).toBe("create_quests_bulk");
    expect(opts.body.actions[0].params.quests).toHaveLength(1);
    expect(opts.body.actions[0].params.quests[0].title).toBe("Train Haki");
    expect(opts.body.actions[0].params.quests[0].skill_id).toBeUndefined();
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });
});
