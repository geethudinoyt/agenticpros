import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Evidence } from "./types.ts";

export interface EvidenceCheck {
  type: string;
  ref: string;
  ok: boolean;
  skipped?: boolean;
  message: string;
}

export interface EvidenceVerdict {
  ok: boolean;
  checks: EvidenceCheck[];
}

/**
 * Local-only evidence checker used before a human presses "Mark verified".
 * - commit evidence must resolve to a commit in the project's repoPath (`git cat-file -e`)
 * - file evidence must exist inside repoPath (path traversal rejected)
 * - test / url / note / screenshot evidence cannot be machine-checked and is skipped
 *
 * It never executes commands from evidence, so a malicious agent string can't run code here.
 */
export function verifyEvidence(repoPath: string, evidence: Evidence[]): EvidenceVerdict {
  const checks: EvidenceCheck[] = [];
  const cleanRepo = (repoPath ?? "").trim();
  if (!cleanRepo || !existsSync(cleanRepo) || !statSync(cleanRepo).isDirectory()) {
    return {
      ok: false,
      checks: [
        {
          type: "repo",
          ref: cleanRepo || "(empty)",
          ok: false,
          message: "repoPath does not exist or is not a directory on this machine",
        },
      ],
    };
  }
  const root = resolve(cleanRepo);

  for (const item of evidence) {
    const type = (item.type ?? "").trim().toLowerCase();
    const ref = (item.ref ?? "").trim();
    if (type === "commit") {
      if (!/^[0-9a-fA-F]{7,40}$/.test(ref)) {
        checks.push({
          type,
          ref,
          ok: false,
          message: "commit evidence must be a 7-40 character hex commit hash",
        });
        continue;
      }
      try {
        execFileSync("git", ["-C", root, "cat-file", "-e", `${ref}^{commit}`], {
          stdio: "ignore",
          timeout: 5000,
          windowsHide: true,
        });
        checks.push({ type, ref, ok: true, message: "commit exists in repository" });
      } catch (err) {
        const code = (err as { code?: string }).code;
        checks.push({
          type,
          ref,
          ok: false,
          message:
            code === "ENOENT"
              ? "git is not installed on this machine"
              : "commit was not found in the repository",
        });
      }
      continue;
    }
    if (type === "file") {
      if (!ref) {
        checks.push({ type, ref, ok: false, message: "empty file path" });
        continue;
      }
      if (isAbsolute(ref)) {
        checks.push({ type, ref, ok: false, message: "use a path relative to the repository root" });
        continue;
      }
      const candidate = resolve(root, ref);
      const rel = relative(root, candidate);
      if (rel.startsWith("..") || rel === "" || candidate === root || !candidate.startsWith(root + sep)) {
        checks.push({ type, ref, ok: false, message: "path is outside the repository" });
        continue;
      }
      if (existsSync(candidate)) {
        checks.push({ type, ref, ok: true, message: "file exists in repository working tree" });
      } else {
        checks.push({ type, ref, ok: false, message: "file does not exist in the repository" });
      }
      continue;
    }
    checks.push({
      type: item.type,
      ref,
      ok: true,
      skipped: true,
      message: "not machine-checked (human/reviewer judgement)",
    });
  }

  const checkable = checks.filter((c) => !c.skipped);
  return { ok: checkable.length === 0 ? true : checkable.every((c) => c.ok), checks };
}
