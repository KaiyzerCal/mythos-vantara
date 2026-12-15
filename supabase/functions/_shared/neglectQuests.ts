// Turns a neglected skill into a ready-to-create quest, in the shape create_quests_bulk takes. No model call: it uses the
// skill's own "Real-world training:" line (or its description) so the quest is a real action, not a generic placeholder.
import type { NeglectedSkill } from "./skillCoverage.ts";

export interface ProposedQuest {
  skill_id: string;
  title: string;
  description: string;
  quest_type: "side";
  difficulty: "Normal";
  category: string;
  completion_criteria: string[];
  pathway?: string;
  linked_skill_names?: string[];
}

const PRACTICE = /Real-world training:\s*([^]*?)\.?\s*$/i;

/** The practice text: the "Real-world training" line if the skill has one, else its first sentence. */
export function practiceFor(s: Pick<NeglectedSkill, "name" | "description">): string {
  const d = (s.description ?? "").trim();
  const m = d.match(PRACTICE);
  if (m?.[1]) return m[1].trim();
  const first = d.split(/(?<=[.!?])\s/)[0]?.trim();
  return first || `Practice ${s.name} in a real situation`;
}

export function proposeQuest(s: NeglectedSkill): ProposedQuest {
  const practice = practiceFor(s);
  const lead = practice.split(/[:;]/)[0].trim();
  const q: ProposedQuest = {
    skill_id: s.id,
    title: `Train ${s.name}`,
    description: `${s.name} has had no quest and no progress for ${s.days_idle ?? "21+"} days. Practice: ${practice}.`,
    quest_type: "side",
    difficulty: "Normal",
    category: s.kind === "sequence" ? "Beyonder" : s.group,
    completion_criteria: [
      `Do the practice: ${lead.charAt(0).toLowerCase()}${lead.slice(1)}`,
      "Spend at least 20 focused minutes on it",
      "Write down what happened and one thing to change next time",
    ],
  };
  // A Beyonder sequence is reached through its pathway (the bulk action resolves it to your current sequence); a general
  // skill is linked by name.
  if (s.kind === "sequence" && s.pathway) q.pathway = s.pathway;
  else q.linked_skill_names = [s.name];
  return q;
}

/** Drafts for the top `limit` neglected skills, most progress at risk first (the list is already in that order). */
export function proposeQuests(list: NeglectedSkill[], limit = 10): ProposedQuest[] {
  return list.slice(0, limit).map(proposeQuest);
}
