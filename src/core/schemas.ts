import { z } from "zod";

export const evidenceSchema = z.object({
  type: z
    .string()
    .min(1)
    .max(30)
    .describe("Kind of evidence: commit, test, file, url, note, screenshot..."),
  ref: z
    .string()
    .min(1)
    .max(600)
    .describe("Concrete reference: commit hash, file path, test command, URL."),
  note: z.string().max(600).optional(),
});

export const planGoalSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .describe("Short local key (e.g. 'auth') that tasks use to reference this goal."),
  title: z.string().min(2).max(160),
  description: z.string().max(2000).default(""),
});

export const planTaskSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe("Short local key (e.g. 'login') that other tasks can reference in dependsOn."),
  title: z.string().min(2).max(160),
  description: z.string().max(4000).default(""),
  dependsOn: z
    .array(z.string().min(1).max(40))
    .max(20)
    .default([])
    .describe("Keys of tasks in this plan that must be done before this task can start."),
  goal: z
    .string()
    .max(40)
    .optional()
    .describe("Key of the goal this task belongs to (must match a goal key in the plan)."),
  acceptance: z
    .array(z.string().min(1).max(400))
    .max(12)
    .default([])
    .describe("Concrete, checkable acceptance criteria."),
  weight: z
    .number()
    .positive()
    .max(100)
    .default(1)
    .describe("Relative effort/size weight (1 = small, 5 = large)."),
  estimate: z
    .string()
    .max(80)
    .default("")
    .describe("Rough order of magnitude, e.g. '1-2h'. Treated as an estimate only."),
});

export const planSchema = z.object({
  goals: z.array(planGoalSchema).min(1).max(20),
  tasks: z.array(planTaskSchema).min(1).max(100),
});

export const newTaskSchema = z.object({
  title: z.string().min(2).max(160),
  description: z.string().max(4000).default(""),
  goal: z.string().max(60).optional().describe("Goal id (or goal title) to attach the task to."),
  acceptance: z.array(z.string().min(1).max(400)).max(12).default([]),
  weight: z.number().positive().max(100).default(1),
  estimate: z.string().max(80).default(""),
});

export const completeTaskSchema = z.object({
  summary: z.string().min(1).max(1500),
  evidence: z.array(evidenceSchema).min(1).max(12),
});

export const requestDecisionSchema = z.object({
  kind: z.enum(["permission", "decision", "question"]).default("permission"),
  prompt: z.string().min(3).max(1500),
  taskId: z.string().max(60).optional(),
});
