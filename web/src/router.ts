export type View =
  | { name: "overview" }
  | { name: "progresses" }
  | { name: "agents" }
  | { name: "project"; slug: string }
  | { name: "inbox" }
  | { name: "activity"; project?: string }
  | { name: "connect" };

export function parseHash(hash: string): View {
  const raw = hash.replace(/^#\/?/, "");
  if (raw === "" || raw === "/") return { name: "overview" };
  if (raw === "progresses") return { name: "progresses" };
  if (raw === "agents") return { name: "agents" };
  if (raw === "inbox") return { name: "inbox" };
  if (raw === "connect") return { name: "connect" };
  if (raw === "activity" || raw.startsWith("activity?")) {
    const qs = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : "";
    const project = new URLSearchParams(qs).get("project") ?? undefined;
    return { name: "activity", project: project || undefined };
  }
  if (raw.startsWith("p/")) {
    const slug = decodeURIComponent(raw.slice(2).split("?")[0]);
    if (slug) return { name: "project", slug };
  }
  return { name: "overview" };
}

export function viewToHash(view: View): string {
  switch (view.name) {
    case "overview":
      return "#/";
    case "progresses":
      return "#/progresses";
    case "agents":
      return "#/agents";
    case "inbox":
      return "#/inbox";
    case "connect":
      return "#/connect";
    case "activity":
      return view.project ? `#/activity?project=${encodeURIComponent(view.project)}` : "#/activity";
    case "project":
      return `#/p/${encodeURIComponent(view.slug)}`;
  }
}
