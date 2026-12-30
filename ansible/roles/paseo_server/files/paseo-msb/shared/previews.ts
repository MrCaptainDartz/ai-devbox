import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const previewEntrySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  instance: z.string(),
  guestPort: z.number().int().min(1).max(65535),
  hostPort: z.number().int().min(1).max(65535),
  url: z.string(),
  externalUrl: z.string().optional(),
  createdAt: z.string(),
});

export type PreviewEntry = z.infer<typeof previewEntrySchema>;

export const listPreviewsRpc = defineRpc({
  name: "devbox.previews.list",
  input: z.object({ workspaceId: z.string().optional() }),
  output: z.object({ previews: z.array(previewEntrySchema) }),
});

export const startPreviewRpc = defineRpc({
  name: "devbox.previews.start",
  input: z.object({ workspaceId: z.string().min(1), guestPort: z.number().int().min(1).max(65535) }),
  output: z.object({ preview: previewEntrySchema }),
});

export const stopPreviewRpc = defineRpc({
  name: "devbox.previews.stop",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ stopped: z.boolean() }),
});
