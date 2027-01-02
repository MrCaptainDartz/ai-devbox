import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  deleteSkillRpc,
  getSkillRpc,
  importSkillRpc,
  listSkillsRpc,
  saveSkillRpc,
  setSkillAutoInvoke,
  setSkillFrontmatterName,
  SKILL_NAME_RE,
  skillDetailSchema,
  skillSummarySchema,
  type SkillSummary,
} from "../shared/skills";

export interface SkillsRuntimeConfig {
  runHelper: (args: string[], timeoutMs?: number) => Promise<string>;
  runHelperWithStdin: (args: string[], stdinText: string, timeoutMs?: number) => Promise<string>;
}

const MAX_IMPORT_SKILLS = 10;
const MAX_FILES_PER_SKILL = 40;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_SKILL_BYTES = 1024 * 1024;
const FETCH_TIMEOUT_MS = 12_000;
const GH_SEG_RE = /^[A-Za-z0-9._-]+$/;
const REL_PART_RE = /^[A-Za-z0-9._-]+$/;

function validateOwnerRepo(rawOwner: string, rawRepo: string): { owner: string; repo: string } {
  const owner = rawOwner;
  const repo = rawRepo.replace(/\.git$/i, "");
  if (!GH_SEG_RE.test(owner) || !GH_SEG_RE.test(repo) || owner === "." || owner === ".." || repo === "." || repo === "..") {
    throw new Error("Invalid GitHub owner or repository name.");
  }
  return { owner, repo };
}

function validateRef(rawRef: string): string {
  const ref = rawRef.trim();
  const parts = ref.split("/");
  if (!ref || ref.length > 200 || parts.some((p) => !p || p === "." || p === ".." || !GH_SEG_RE.test(p))) {
    throw new Error(`Invalid Git branch or tag '${rawRef}'.`);
  }
  return ref;
}

function encodePathSegments(p: string): string {
  return p.split("/").map(encodeURIComponent).join("/");
}

type ParsedSource =
  | { kind: "raw"; url: string; fallbackName: string }
  | { kind: "repo"; owner: string; repo: string; ref?: string; path: string; exactOnly: boolean };

function slugifyName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!SKILL_NAME_RE.test(slug)) {
    throw new Error(`Could not derive a valid skill name from '${raw}'. Specify a custom name.`);
  }
  return slug;
}

function cleanSubpath(raw: string): string {
  const parts = raw.split("/").filter(Boolean);
  for (const part of parts) {
    if (part === "." || part === ".." || !REL_PART_RE.test(part)) {
      throw new Error(`Invalid path segment '${part}' in skill source.`);
    }
  }
  return parts.join("/");
}

function parseSkillSource(rawInput: string): ParsedSource {
  const input = rawInput.trim();
  if (!input) throw new Error("Enter a GitHub repository path or URL.");

  if (/^https?:\/\//i.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new Error("Invalid URL.");
    }
    if (url.protocol !== "https:") throw new Error("Only https:// GitHub URLs are supported.");
    if (url.username || url.password) throw new Error("Credentials in URLs are not allowed.");

    const host = url.hostname.toLowerCase();
    const segs = url.pathname.split("/").filter(Boolean);
    if (host === "raw.githubusercontent.com") {
      if (segs.length < 4 || segs[segs.length - 1] !== "SKILL.md") {
        throw new Error("Raw GitHub URL must point directly to a SKILL.md file.");
      }
      const { owner, repo } = validateOwnerRepo(segs[0], segs[1]);
      const ref = validateRef(segs[2]);
      const relPath = cleanSubpath(segs.slice(3).join("/"));
      const parent = segs.length >= 5 ? segs[segs.length - 2] : repo;
      return {
        kind: "raw",
        url: `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodePathSegments(ref)}/${encodePathSegments(relPath)}`,
        fallbackName: parent,
      };
    }
    if (host !== "github.com") {
      throw new Error("Only github.com and raw.githubusercontent.com URLs are supported.");
    }
    if (segs.length < 2) throw new Error("GitHub URL must include owner/repo.");
    const { owner, repo } = validateOwnerRepo(segs[0], segs[1]);
    if (segs.length >= 4 && (segs[2] === "tree" || segs[2] === "blob")) {
      const ref = validateRef(segs[3]);
      const rest = segs.slice(4);
      const exactOnly = segs[2] === "blob" && rest[rest.length - 1] === "SKILL.md";
      if (exactOnly) rest.pop();
      return { kind: "repo", owner, repo, ref, path: cleanSubpath(rest.join("/")), exactOnly };
    }
    const rest = segs.slice(2);
    const exactOnly = rest[rest.length - 1] === "SKILL.md";
    if (exactOnly) rest.pop();
    return { kind: "repo", owner, repo, path: cleanSubpath(rest.join("/")), exactOnly };
  }

  const segs = input.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (segs.length < 2) {
    throw new Error("Use 'owner/repo/path/to/skill' or a GitHub URL.");
  }
  const { owner, repo } = validateOwnerRepo(segs[0], segs[1]);
  const rest = segs.slice(2);
  const exactOnly = rest[rest.length - 1] === "SKILL.md";
  if (exactOnly) rest.pop();
  return { kind: "repo", owner, repo, path: cleanSubpath(rest.join("/")), exactOnly };
}

async function fetchGitHubBytes(url: string, maxBytes: number, accept?: string): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || (parsed.hostname !== "api.github.com" && parsed.hostname !== "raw.githubusercontent.com")) {
    throw new Error(`Disallowed fetch target: ${parsed.hostname}`);
  }
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      "User-Agent": "paseo-msb",
      ...(accept ? { Accept: accept } : {}),
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub returned HTTP ${res.status} for ${parsed.pathname}.`);
  }
  const lenHeader = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw new Error(`Downloaded file exceeds ${maxBytes} byte limit.`);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Downloaded file exceeds ${maxBytes} byte limit.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function fetchGitHubJson<T>(url: string): Promise<T> {
  const bytes = await fetchGitHubBytes(url, 4 * 1024 * 1024, "application/vnd.github+json");
  return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as T;
}

function isSafeRelFile(rel: string): boolean {
  if (!rel || rel.length > 200 || rel.includes("\\") || rel.startsWith("/") || rel.endsWith("/")) return false;
  const parts = rel.split("/");
  if (parts.length > 5) return false;
  return parts.every((p) => p.length > 0 && p !== "." && p !== ".." && !p.startsWith(".") && REL_PART_RE.test(p));
}

function decodeUtf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function registerSkills(server: PluginServerContext, cfg: SkillsRuntimeConfig): () => void {
  const listOutSchema = z.object({ skills: z.array(skillSummarySchema) });
  const setOutSchema = z.object({ skill: skillSummarySchema });
  const rmOutSchema = z.object({ deleted: z.string() });

  server.handle(listSkillsRpc, async () => {
    const raw = await cfg.runHelper(["skill", "list"], 10_000);
    return listOutSchema.parse(JSON.parse(raw));
  });

  server.handle(getSkillRpc, async (input) => {
    const raw = await cfg.runHelperWithStdin(["skill", "get"], JSON.stringify({ name: input.name }), 10_000);
    return skillDetailSchema.parse(JSON.parse(raw));
  });

  server.handle(saveSkillRpc, async (input) => {
    const payload = {
      name: input.name,
      content: input.content,
      ...(input.preserveExtraFiles ? { preserveExtraFiles: true } : {}),
      ...(input.createOnly ? { createOnly: true } : {}),
    };
    const raw = await cfg.runHelperWithStdin(["skill", "set"], JSON.stringify(payload), 15_000);
    return setOutSchema.parse(JSON.parse(raw));
  });

  server.handle(importSkillRpc, async (input) => {
    const allowAuto = input.allowAutoInvoke ?? true;
    if (input.forge) {
      if (!input.repo) throw new Error("Repository (owner/name) is required when importing from a forge.");
      const payload = {
        forge: input.forge,
        repo: input.repo,
        ...(input.path ? { path: input.path } : {}),
        ...(input.ref ? { ref: input.ref } : {}),
        ...(input.name ? { name: input.name } : {}),
        allowAutoInvoke: allowAuto,
      };
      const raw = await cfg.runHelperWithStdin(["skill", "import"], JSON.stringify(payload), 28_000);
      return listOutSchema.parse(JSON.parse(raw));
    }

    if (!input.source?.trim()) {
      throw new Error("Enter a GitHub repository path or URL.");
    }
    const parsed = parseSkillSource(input.source);
    const imported: SkillSummary[] = [];

    if (parsed.kind === "raw") {
      const bytes = await fetchGitHubBytes(parsed.url, MAX_FILE_BYTES);
      const rawText = decodeUtf8Text(bytes);
      if (!rawText || !rawText.trim()) throw new Error("SKILL.md must be valid non-empty UTF-8 text.");
      let content = setSkillAutoInvoke(rawText, allowAuto);
      if (input.name) content = setSkillFrontmatterName(content, input.name);
      if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
        throw new Error(`SKILL.md exceeds ${MAX_FILE_BYTES} byte limit.`);
      }
      const name = input.name ?? slugifyName(parsed.fallbackName);
      const out = await cfg.runHelperWithStdin(["skill", "set"], JSON.stringify({ name, files: { "SKILL.md": content } }), 15_000);
      imported.push(setOutSchema.parse(JSON.parse(out)).skill);
      return { skills: imported };
    }

    const { owner, repo, path: subpath, exactOnly } = parsed;
    let ref = parsed.ref;
    if (!ref) {
      const meta = await fetchGitHubJson<{ default_branch?: string }>(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      );
      ref = validateRef(meta.default_branch?.trim() || "main");
    }

    const treeRes = await fetchGitHubJson<{ truncated?: boolean; tree?: Array<{ path?: string; type?: string; mode?: string; size?: number }> }>(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodePathSegments(ref)}?recursive=1`,
    );
    const blobs = (treeRes.tree ?? []).filter(
      (e): e is { path: string; type: "blob"; mode?: string; size?: number } =>
        e.type === "blob" && e.mode !== "120000" && typeof e.path === "string",
    );

    const allSkillDirs = Array.from(
      new Set(
        blobs
          .filter((b) => b.path.split("/").pop() === "SKILL.md")
          .map((b) => {
            const idx = b.path.lastIndexOf("/");
            return idx === -1 ? "" : b.path.slice(0, idx);
          }),
      ),
    ).sort();
    const prefix = subpath ? `${subpath}/` : "";
    const skillDirs = allSkillDirs.filter((dir) =>
      exactOnly ? dir === subpath : dir === subpath || dir.startsWith(prefix),
    );

    if (skillDirs.length === 0) {
      const hint = treeRes.truncated ? " (repository tree was truncated; specify a narrower subfolder)" : "";
      throw new Error(`No SKILL.md found in ${owner}/${repo}${subpath ? `/${subpath}` : ""}${hint}.`);
    }
    if (skillDirs.length > MAX_IMPORT_SKILLS) {
      throw new Error(`Found ${skillDirs.length} skills (max ${MAX_IMPORT_SKILLS} per import). Specify a narrower subfolder.`);
    }
    if (input.name && skillDirs.length > 1) {
      throw new Error("Custom name can only be used when importing a single skill.");
    }

    // Download and validate every skill before writing so a mid-batch failure leaves nothing partial.
    const staged: Array<{ name: string; files: Record<string, string> }> = [];
    const seenNames = new Set<string>();
    for (const dir of skillDirs) {
      const dirPrefix = dir ? `${dir}/` : "";
      const nestedSkillPrefixes = allSkillDirs
        .filter((other) => other !== dir && other.startsWith(dirPrefix))
        .map((other) => `${other}/`);
      const rawName = input.name ?? slugifyName(dir ? dir.split("/").pop() ?? repo : repo);
      if (seenNames.has(rawName)) {
        throw new Error(`Duplicate skill name '${rawName}' in imported folder. Import subfolders separately.`);
      }
      seenNames.add(rawName);
      const candidates = blobs
        .filter((b) => {
          if (!b.path.startsWith(dirPrefix)) return false;
          if (nestedSkillPrefixes.some((np) => b.path.startsWith(np))) return false;
          const rel = b.path.slice(dirPrefix.length);
          if (rel === "agents/openai.yaml") return false;
          return isSafeRelFile(rel);
        })
        .sort((a, b) => a.path.localeCompare(b.path));

      if (candidates.length > MAX_FILES_PER_SKILL) {
        throw new Error(`Skill '${rawName}' has ${candidates.length} files (max ${MAX_FILES_PER_SKILL}).`);
      }

      const fetched: Array<{ rel: string; text: string }> = [];
      for (let i = 0; i < candidates.length; i += 6) {
        const batch = candidates.slice(i, i + 6);
        const results = await Promise.all(
          batch.map(async (blob) => {
            const rel = blob.path.slice(dirPrefix.length);
            if (typeof blob.size === "number" && blob.size > MAX_FILE_BYTES) {
              if (rel === "SKILL.md") throw new Error(`Skill '${rawName}' SKILL.md exceeds ${MAX_FILE_BYTES} bytes.`);
              return null;
            }
            const rawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodePathSegments(ref)}/${encodePathSegments(blob.path)}`;
            let bytes: Uint8Array;
            try {
              bytes = await fetchGitHubBytes(rawUrl, MAX_FILE_BYTES);
            } catch (err) {
              if (rel !== "SKILL.md" && err instanceof Error && err.message.includes("byte limit")) {
                return null;
              }
              throw err;
            }
            const text = decodeUtf8Text(bytes);
            if (text === null) {
              if (rel === "SKILL.md") throw new Error(`Skill '${rawName}' SKILL.md is not valid UTF-8 text.`);
              return null;
            }
            let finalText = rel === "SKILL.md" ? setSkillAutoInvoke(text, allowAuto) : text;
            if (rel === "SKILL.md" && input.name) finalText = setSkillFrontmatterName(finalText, input.name);
            if (rel === "SKILL.md" && Buffer.byteLength(finalText, "utf8") > MAX_FILE_BYTES) {
              throw new Error(`Skill '${rawName}' SKILL.md exceeds ${MAX_FILE_BYTES} bytes.`);
            }
            return { rel, text: finalText };
          }),
        );
        for (const item of results) {
          if (item) fetched.push(item);
        }
      }

      const files: Record<string, string> = {};
      let totalBytes = 0;
      for (const item of fetched) {
        totalBytes += Buffer.byteLength(item.text, "utf8");
        if (totalBytes > MAX_SKILL_BYTES) {
          throw new Error(`Skill '${rawName}' exceeds total size limit (${MAX_SKILL_BYTES} bytes).`);
        }
        files[item.rel] = item.text;
      }

      if (!files["SKILL.md"]?.trim()) {
        throw new Error(`Skill '${rawName}' is missing a valid SKILL.md.`);
      }
      staged.push({ name: rawName, files });
    }

    const batchOut = await cfg.runHelperWithStdin(["skill", "set"], JSON.stringify({ skills: staged }), 20_000);
    return listOutSchema.parse(JSON.parse(batchOut));
  });

  server.handle(deleteSkillRpc, async (input) => {
    const raw = await cfg.runHelperWithStdin(["skill", "rm"], JSON.stringify({ name: input.name }), 10_000);
    return rmOutSchema.parse(JSON.parse(raw));
  });

  return () => {};
}
