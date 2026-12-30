import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const portForwardSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  instance: z.string(),
  guestPort: z.number().int().min(1).max(65535),
  hostPort: z.number().int().min(1).max(65535),
  url: z.string(),
  externalUrl: z.string().optional(),
  createdAt: z.string(),
});

export type PortForward = z.infer<typeof portForwardSchema>;

export const listPortsRpc = defineRpc({
  name: "devbox.ports.list",
  input: z.object({ workspaceId: z.string().optional() }),
  output: z.object({ forwards: z.array(portForwardSchema) }),
});

export const startPortForwardRpc = defineRpc({
  name: "devbox.ports.start",
  input: z.object({ workspaceId: z.string().min(1), guestPort: z.number().int().min(1).max(65535) }),
  output: z.object({ forward: portForwardSchema }),
});

export const stopPortForwardRpc = defineRpc({
  name: "devbox.ports.stop",
  input: z.object({ id: z.string().min(1) }),
  output: z.object({ stopped: z.boolean() }),
});
