import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const FORGE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const REPO_RE = /^([A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;
export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const HTTPS_URL_RE = /^https:\/\/[A-Za-z0-9._:/-]+$/;

export const projectInfoSchema = z.object({
  id: z.string(),
  paseoProjectId: z.string().optional(),
  forge: z.string(),
  repo: z.string(),
  path: z.string(),
  branch: z.string(),
  sha: z.string(),
});

export const syncResultSchema = z.object({
  project: z.string(),
  ok: z.boolean(),
  sha: z.string().optional(),
  error: z.string().optional(),
});

export const listProjectsRpc = defineRpc({
  name: "devbox.projects.list",
  input: z.object({}),
  output: z.object({ forges: z.array(z.string()), projects: z.array(projectInfoSchema) }),
});

export const importProjectRpc = defineRpc({
  name: "devbox.projects.import",
  input: z.object({
    forge: z.string().regex(FORGE_RE).optional(),
    repo: z.string().regex(REPO_RE).optional(),
    url: z.string().regex(HTTPS_URL_RE).optional(),
  }),
  output: z.object({ path: z.string(), projectId: z.string().nullable() }),
});

export const syncProjectsRpc = defineRpc({
  name: "devbox.projects.sync",
  input: z.object({ project: z.string().regex(PROJECT_ID_RE).optional() }),
  output: z.object({ results: z.array(syncResultSchema) }),
});

export const deleteProjectRpc = defineRpc({
  name: "devbox.projects.delete",
  input: z.object({ project: z.string().regex(PROJECT_ID_RE) }),
  output: z.object({ deleted: z.string(), projectId: z.string().nullable() }),
});
