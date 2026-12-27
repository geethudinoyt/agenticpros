function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Branded landing page served by the local engine at http://127.0.0.1:8787/ */
export function localHomeHtml(info: {
  workspaceName: string;
  apiUrl: string;
  mcpUrl: string;
  dashboardUrl: string;
  hostedUrl?: string;
  dataFile: string;
}): string {
  const primaryLabel = info.dashboardUrl.includes("/app/") ? "Open dashboard" : "Open dashboard";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Command Center — Local engine</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='18' fill='%230a101a'/%3E%3Ccircle cx='32' cy='32' r='21' fill='none' stroke='%2363d29b' stroke-width='8'/%3E%3Ccircle cx='32' cy='32' r='11' fill='%230a101a'/%3E%3C/svg%3E" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 28px;
    background: radial-gradient(700px 340px at 50% 0%, rgba(165,180,255,.07), transparent 70%), #0b0c0f;
    color: #e9ebef; font: 14px/1.5 "Inter", "Segoe UI", system-ui, sans-serif;
  }
  .wrap { width: min(680px, 100%); }
  .brand { display: flex; align-items: center; gap: 11px; margin-bottom: 22px; }
  .mark {
    width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center;
    background: conic-gradient(from 200deg, #63d29b, #8fa8ff, #7c6cff, #63d29b);
  }
  .mark span { width: 18px; height: 18px; border-radius: 50%; background: #0a0c10; box-shadow: 0 0 0 3px rgba(9,11,15,.92); }
  .brand strong { font-size: 15px; font-weight: 650; display: block; letter-spacing: -.01em; }
  .brand small { color: #7d848f; font-size: 11.5px; }
  .card {
    border: 1px solid #23262c; border-radius: 14px; padding: 28px 28px 24px;
    background: linear-gradient(180deg, rgba(21,24,29,.97), rgba(15,17,21,.97));
    box-shadow: 0 28px 70px rgba(0,0,0,.45);
  }
  .chip {
    display: inline-flex; align-items: center; gap: 7px; height: 24px; padding: 0 10px;
    border-radius: 99px; border: 1px solid rgba(99,210,155,.28); background: rgba(99,210,155,.08);
    color: #7fdfb4; font-size: 11px; font-weight: 600; margin-bottom: 16px;
  }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: #63d29b; box-shadow: 0 0 0 0 rgba(99,210,155,.5); animation: pulse 2s infinite; }
  h1 { margin: 0 0 8px; font-size: 24px; font-weight: 600; letter-spacing: -.025em; }
  p.lead { margin: 0 0 20px; color: #8b919c; font-size: 13px; line-height: 1.65; max-width: 60ch; }
  .rows { border-top: 1px solid #1e2228; margin-bottom: 20px; }
  .row { display: flex; justify-content: space-between; gap: 14px; padding: 9px 0; border-bottom: 1px solid #1e2228; font-size: 12px; }
  .row span { color: #8b919c; flex-shrink: 0; }
  .row code { color: #b9c2d0; font-family: "JetBrains Mono", ui-monospace, Consolas, monospace; font-size: 11px; text-align: right; overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; }
  a.btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 38px; padding: 0 18px;
    border-radius: 9px; font-size: 13px; font-weight: 600; text-decoration: none; transition: background .15s ease, border-color .15s ease;
  }
  a.primary { background: #a5b4ff; color: #0c0e15; }
  a.primary:hover { background: #b6c2ff; }
  a.ghost { border: 1px solid #2a2d34; background: #17191d; color: #d3d7de; }
  a.ghost:hover { background: #1d2026; border-color: #363b45; }
  .note { margin-top: 16px; color: #6d747f; font-size: 11.5px; line-height: 1.65; }
  .note b { color: #9aa1ac; font-weight: 550; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(99,210,155,.5); } 70% { box-shadow: 0 0 0 7px rgba(99,210,155,0); } 100% { box-shadow: 0 0 0 0 rgba(99,210,155,0); } }
  @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
</style>
</head>
<body>
  <div class="wrap">
    <div class="brand">
      <div class="mark" aria-hidden="true"><span></span></div>
      <div><strong>Command Center</strong><small>Local engine · agent progress, verified</small></div>
    </div>
    <div class="card">
      <span class="chip"><i class="dot"></i> Running on this machine</span>
      <h1>Your local engine is live.</h1>
      <p class="lead">
        This is the Command Center engine on your computer: the API, the MCP server and all project data stay here.
        The dashboard is only a view over it — open it below and it connects automatically, no token to copy.
      </p>
      <div class="rows">
        <div class="row"><span>Workspace</span><code>${esc(info.workspaceName)}</code></div>
        <div class="row"><span>API</span><code>${esc(info.apiUrl)}</code></div>
        <div class="row"><span>MCP endpoint</span><code>${esc(info.mcpUrl)}</code></div>
        <div class="row"><span>Data</span><code>${esc(info.dataFile)}</code></div>
      </div>
      <div class="actions">
        <a class="btn primary" href="${esc(info.dashboardUrl)}">${esc(primaryLabel)}</a>
        ${info.hostedUrl ? `<a class="btn ghost" href="${esc(info.hostedUrl)}" target="_blank" rel="noreferrer">Open hosted dashboard</a>` : ""}
      </div>
      <p class="note">
        <b>Next:</b> open the dashboard and press <b>Copy agent setup prompt</b> — paste it into any MCP agent and it will
        connect to this engine, register itself, plan and start tracking. Other sessions appear on the Agents page, and
        rate-limited agents show a paused notice with their reset time.
      </p>
    </div>
  </div>
</body>
</html>`;
}
