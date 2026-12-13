// Branch names: the UI previews exactly the string the server hands to `git checkout -B`.

const MAX_BRANCH_NAME = 200;

export const branchNameFromRef = (refName: string | undefined): string | undefined => {
  const trimmed = (refName ?? "").trim();
  if (!trimmed) return undefined;
  const stripped = trimmed.replace(/^(?:refs\/heads\/|refs\/remotes\/[^/]+\/|refs\/tags\/|origin\/)/, "");
  return stripped || undefined;
};

// Normalise to a name accepted by `git check-ref-format --branch` (no `.lock` segment or `HEAD`).
export const sanitizeBranchName = (raw: string | undefined): string => {
  const cleaned = (branchNameFromRef(raw) ?? "")
    .replace(/[^A-Za-z0-9._/-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\/{2,}/g, "/")
    .split("/")
    .map((part) => part.replace(/^[-.]+|[-.]+$/g, "").replace(/\.lock$/i, "-lock").replace(/^[-.]+|[-.]+$/g, ""))
    .filter(Boolean)
    .join("/")
    .slice(0, MAX_BRANCH_NAME)
    .replace(/[-./]+$/g, "")
    .replace(/\.lock$/i, "-lock")
    .replace(/[-./]+$/g, "");
  return cleaned === "HEAD" ? "" : cleaned;
};
