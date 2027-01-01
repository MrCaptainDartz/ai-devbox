import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export const piThinkingLevelSchema = z.enum(PI_THINKING_LEVELS);

export const devboxSettingsSchema = z.object({
  gitUserName: z.string(),
  gitUserEmail: z.string(),
  idleStopMinutes: z.number().int().min(0).max(1440),
  defaultMemoryGb: z.number().int().min(2),
  piDefaultThinkingLevel: piThinkingLevelSchema.nullable(),
  gatewayEnabled: z.boolean(),
});

export type DevboxSettings = z.infer<typeof devboxSettingsSchema>;

export const getSettingsRpc = defineRpc({
  name: "devbox.settings.get",
  input: z.object({}),
  output: devboxSettingsSchema,
});

export const updateSettingsRpc = defineRpc({
  name: "devbox.settings.update",
  input: z.object({
    gitUserName: z.string().min(1).max(80).optional(),
    gitUserEmail: z.string().min(1).max(120).optional(),
    idleStopMinutes: z.number().int().min(0).max(1440).optional(),
    defaultMemoryGb: z.number().int().min(2).max(256).optional(),
    piDefaultThinkingLevel: piThinkingLevelSchema.optional(),
  }),
  output: devboxSettingsSchema,
});
