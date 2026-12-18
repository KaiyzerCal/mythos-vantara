import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TodayWindow } from "@/components/TodayWindow";

const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();

describe("TodayWindow", () => {
  it("shows the next step, the System quests with time left, and what is due", () => {
    const quests = [
      { id: "1", title: "Train Haki", status: "active", category: "System Daily", deadline: inHours(7), xp_reward: 60 },
      { id: "2", title: "File the motion", status: "active", category: "Legal", deadline: inHours(30) },
    ];
    render(<MemoryRouter><TodayWindow quests={quests} skills={[]} /></MemoryRouter>);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText(/Do today's System quest: Train Haki/)).toBeTruthy();
    expect(screen.getByText("System quests")).toBeTruthy();
    expect(screen.getByText("File the motion")).toBeTruthy();
    expect(screen.getByText(/in 30h|in 2d|in 1d/)).toBeTruthy();
  });
  it("says you are clear when nothing needs attention", () => {
    render(<MemoryRouter><TodayWindow quests={[]} skills={[]} /></MemoryRouter>);
    expect(screen.getByText("You are clear. Pick the next quest.")).toBeTruthy();
  });
});
