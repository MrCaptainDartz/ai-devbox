import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { FORGE_RE, REPO_RE } from "./projects";

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const DISABLE_AUTO_KEY_RE = /^disable-model-invocation\s*:\s*(.*)$/i;
const FRONTMATTER_NAME_RE = /^name\s*:/i;

export function setSkillFrontmatterName(markdown: string, name: string): string {
  const trailingNewline = markdown.endsWith("\n");
  const lines = markdown.replace(/\r?\n$/, "").split(/\r?\n/);
  const end = lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
  if (end < 0) return markdown;

  let replaced = false;
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && i < end && FRONTMATTER_NAME_RE.test(lines[i])) {
      if (!replaced) {
        kept.push(`name: ${name}`);
        replaced = true;
      }
      continue;
    }
    kept.push(lines[i]);
  }
  if (!replaced) kept.splice(1, 0, `name: ${name}`);
  return kept.join("\n") + (trailingNewline ? "\n" : "");
}

export function parseSkillAutoInvoke(markdown: string): boolean {
  const lines = markdown.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return true;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return true;
  let autoInvoke = true;
  for (let i = 1; i < end; i++) {
    const m = DISABLE_AUTO_KEY_RE.exec(lines[i]);
    if (!m) continue;
    const clean = m[1].replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "").toLowerCase();
    if (clean === "true" || clean === "yes" || clean === "1") autoInvoke = false;
    else if (clean === "false" || clean === "no" || clean === "0") autoInvoke = true;
  }
  return autoInvoke;
}

export function setSkillAutoInvoke(markdown: string, enabled: boolean): string {
  const trailingNewline = markdown.endsWith("\n");
  const lines = markdown.replace(/\r?\n$/, "").split(/\r?\n/);
  const end = lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;

  if (end < 0) {
    if (enabled) return markdown;
    return `---\ndisable-model-invocation: true\n---\n${markdown}`;
  }

  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && i < end && DISABLE_AUTO_KEY_RE.test(lines[i])) continue;
    if (!enabled && i === end) kept.push("disable-model-invocation: true");
    kept.push(lines[i]);
  }
  return kept.join("\n") + (trailingNewline ? "\n" : "");
}

export function validateSkillName(raw: string): string | null {
  const s = raw.trim();
  if (!SKILL_NAME_RE.test(s)) {
    return "Skill name must use lowercase letters, digits, or hyphens (1..64 chars).";
  }
  return null;
}

export const skillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  autoInvoke: z.boolean(),
  fileCount: z.number().int().min(1),
  totalBytes: z.number().int().min(0),
  updatedAt: z.string(),
});

export type SkillSummary = z.infer<typeof skillSummarySchema>;

export const skillDetailSchema = skillSummarySchema.extend({
  content: z.string(),
  extraFiles: z.array(z.string()),
});

export type SkillDetail = z.infer<typeof skillDetailSchema>;

export const listSkillsRpc = defineRpc({
  name: "devbox.skills.list",
  input: z.object({}),
  output: z.object({ skills: z.array(skillSummarySchema) }),
});

export const getSkillRpc = defineRpc({
  name: "devbox.skills.get",
  input: z.object({ name: z.string().regex(SKILL_NAME_RE) }),
  output: skillDetailSchema,
});

export const saveSkillRpc = defineRpc({
  name: "devbox.skills.save",
  input: z.object({
    name: z.string().regex(SKILL_NAME_RE),
    content: z.string().min(1).max(256 * 1024),
    preserveExtraFiles: z.boolean().optional(),
    createOnly: z.boolean().optional(),
  }),
  output: z.object({ skill: skillSummarySchema }),
});

export const importSkillRpc = defineRpc({
  name: "devbox.skills.import",
  input: z.object({
    source: z.string().trim().max(500).optional(),
    forge: z.string().regex(FORGE_RE).optional(),
    repo: z.string().regex(REPO_RE).optional(),
    path: z.string().trim().max(200).optional(),
    ref: z.string().trim().max(200).optional(),
    name: z.string().regex(SKILL_NAME_RE).optional(),
    allowAutoInvoke: z.boolean().optional(),
  }),
  output: z.object({ skills: z.array(skillSummarySchema) }),
});

export const deleteSkillRpc = defineRpc({
  name: "devbox.skills.delete",
  input: z.object({ name: z.string().regex(SKILL_NAME_RE) }),
  output: z.object({ deleted: z.string() }),
});
