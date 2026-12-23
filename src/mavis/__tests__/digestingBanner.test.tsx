import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const status = vi.hoisted(() => ({ value: null as any }));
vi.mock("@/hooks/useDigestingStatus", () => ({ useDigestingStatus: () => status.value }));
import { DigestingBanner } from "@/components/DigestingBanner";

const base = { pathway: "Black Sun", sequence: "Eclipse Agent", seq_number: 6, proficiency: 42, digesting: true, day: 2, of: 7, opens_on: "2026-12-29", asks: "You read the room and decide.", acting_quest_open: false, acting_title: "Act the role: Eclipse Agent" };

describe("DigestingBanner", () => {
  beforeEach(() => { status.value = null; });

  it("shows the day, the earliest finish and the role while the sequence is digesting", () => {
    status.value = base;
    render(<MemoryRouter><DigestingBanner /></MemoryRouter>);
    expect(screen.getByText("Digesting")).toBeTruthy();
    expect(screen.getByText("Seq.6 Eclipse Agent")).toBeTruthy();
    expect(screen.getByText(/day 2 of 7/)).toBeTruthy();
    expect(screen.getByText("You read the room and decide.")).toBeTruthy();
    expect(screen.queryByText("your acting quest is waiting")).toBeNull();
  });
  it("points at the acting quest when one is open", () => {
    status.value = { ...base, acting_quest_open: true };
    render(<MemoryRouter><DigestingBanner /></MemoryRouter>);
    expect(screen.getByText("your acting quest is waiting")).toBeTruthy();
  });
  it("shows nothing once the minimum stay is over, or when there is no status", () => {
    status.value = { ...base, digesting: false };
    const { container, rerender } = render(<MemoryRouter><DigestingBanner /></MemoryRouter>);
    expect(container.innerHTML).toBe("");
    status.value = null;
    rerender(<MemoryRouter><DigestingBanner /></MemoryRouter>);
    expect(container.innerHTML).toBe("");
  });
});
