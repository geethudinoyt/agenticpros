/**
 * Setup reference for every popular MCP-capable coding agent / IDE.
 * Verified against each vendor's docs (see `docs` links) — keep entries short,
 * accurate and copy-pasteable. The stdio wrapper `command-center-agent-mcp`
 * is the recommended route for all of them (it auto-starts the local engine and
 * needs no token); remote HTTP is listed where the harness supports it.
 */

export interface HarnessCtx {
  token: string;
  mcpUrl: string;
  apiBase: string;
}

export type HarnessGroup = "Terminal agents" | "AI IDEs" | "VS Code extensions" | "Editors & platforms" | "Chat & assistant apps";

export interface Harness {
  id: string;
  name: string;
  group: HarnessGroup;
  /** Where the config lives / how to open the MCP settings. */
  where: string;
  /** One-line "how": CLI command or what to do. */
  how: string;
  /** Recommended stdio wrapper snippet (JSON / TOML / YAML / shell). */
  code: (ctx: HarnessCtx) => string;
  /** Optional remote Streamable HTTP snippet for harnesses that support it. */
  remote?: (ctx: HarnessCtx) => string;
  note?: string;
  docs: string;
  keywords?: string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

const stdioServer = () => ({ command: "npx", args: ["-y", "command-center-agent-mcp"] });
const standardJson = () => json({ mcpServers: { "command-center": stdioServer() } });
const standardRemoteUrl = (ctx: HarnessCtx) =>
  json({
    mcpServers: {
      "command-center": { url: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
    },
  });
const standardRemoteServerUrl = (ctx: HarnessCtx) =>
  json({
    mcpServers: {
      "command-center": { serverUrl: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
    },
  });

const WIN_NOTE =
  "On Windows, if the client cannot launch npx directly, use command \"cmd\" with args [\"/c\", \"npx\", \"-y\", \"command-center-agent-mcp\"] (or prefix an existing CLI command with cmd /c).";

export const HARNESSES: Harness[] = [
  /* ----------------------------- terminal agents ---------------------------- */
  {
    id: "opencode",
    name: "OpenCode",
    group: "Terminal agents",
    where: "~/.config/opencode/opencode.json (global) or opencode.json in the project",
    how: "Merge the mcp block into your opencode.json.",
    code: () =>
      json({
        mcp: {
          "command-center": { type: "local", command: ["npx", "-y", "command-center-agent-mcp"], enabled: true },
        },
      }),
    remote: (ctx) =>
      json({
        mcp: {
          "command-center": {
            type: "remote",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
            enabled: true,
          },
        },
      }),
    note: "If your build nests servers under mcp.servers, add the same entry there. Key names: type local/remote, command array, url, headers, enabled.",
    docs: "https://opencode.ai/docs/mcp-servers/",
    keywords: "opencode terminal",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    group: "Terminal agents",
    where: "User scope via CLI (stored in ~/.claude.json); project scope in .mcp.json",
    how: "Run once in a terminal (any folder).",
    code: () =>
      [
        "# stdio wrapper (recommended) — auto-starts engine + session tracking",
        "claude mcp add --scope user command-center -- npx -y command-center-agent-mcp",
        "",
        "# Windows, if npx is not resolved:",
        "claude mcp add --scope user command-center -- cmd /c npx -y command-center-agent-mcp",
      ].join("\n"),
    remote: (ctx) =>
      [
        "claude mcp add --scope user --transport http command-center " + ctx.mcpUrl + " \\",
        `  --header "Authorization: Bearer ${ctx.token}"`,
      ].join("\n"),
    note: "Verify with `claude mcp list`. Inside a session use /mcp. Project-scoped .mcp.json uses the standard mcpServers JSON shape.",
    docs: "https://code.claude.com/docs/en/mcp",
    keywords: "claude anthropic",
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI",
    group: "Terminal agents",
    where: "~/.codex/config.toml (global) or .codex/config.toml in the project",
    how: "Add the table or run the CLI command.",
    code: () =>
      ["# CLI", "codex mcp add command-center -- npx -y command-center-agent-mcp", "", "# or ~/.codex/config.toml", "[mcp_servers.command-center]", 'command = "npx"', 'args = ["-y", "command-center-agent-mcp"]'].join("\n"),
    remote: (ctx) =>
      ["# ~/.codex/config.toml", "[mcp_servers.command-center]", `url = "${ctx.mcpUrl}"`, "", "[mcp_servers.command-center.http_headers]", `Authorization = "Bearer ${ctx.token}"`].join("\n"),
    note: "Shared by the Codex CLI and the IDE extension. On Windows use command = \"cmd\" and args = [\"/c\", \"npx\", \"-y\", \"command-center-agent-mcp\"] if needed.",
    docs: "https://developers.openai.com/codex/mcp",
    keywords: "codex openai gpt",
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    group: "Terminal agents",
    where: "~/.gemini/settings.json (global) or .gemini/settings.json in the project",
    how: "Add under mcpServers, or use `gemini mcp add`.",
    code: () =>
      [
        "# CLI",
        "gemini mcp add command-center npx -y command-center-agent-mcp",
        "",
        "# or ~/.gemini/settings.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": { httpUrl: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Gemini CLI uses httpUrl (not url) for remote Streamable HTTP servers.",
    docs: "https://geminicli.com/docs/tools/mcp-server/",
    keywords: "gemini google",
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    group: "Terminal agents",
    where: "~/.qwen/settings.json (global) or .qwen/settings.json in the project",
    how: "Add under mcpServers, or use `qwen mcp add`.",
    code: () => standardJson(),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": { httpUrl: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Qwen Code follows the Gemini CLI settings format (project .mcp.json with mcpServers also works).",
    docs: "https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp",
    keywords: "qwen alibaba",
  },
  {
    id: "qoder",
    name: "Qoder",
    group: "Terminal agents",
    where: "~/.qoder/settings.json (CLI) · Qoder IDE: Settings → MCP Server → + Add (~/.qoder/mcp.json) · project .mcp.json",
    how: "CLI: qoder mcp add command-center -- npx -y command-center-agent-mcp. IDE: paste the JSON below in Settings → MCP Server.",
    code: () =>
      ["# Qoder CLI", "qoder mcp add command-center -- npx -y command-center-agent-mcp", "", "# Qoder IDE (~/.qoder/mcp.json) or ~/.qoder/settings.json → mcpServers", standardJson()].join("\n"),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": {
            type: "http",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "Use /mcp inside the CLI (or /mcp reload) to check status. Project servers in .mcp.json need approval unless mcp.enableAllProjectMcpServers is true.",
    docs: "https://docs.qoder.com/cli/mcp-reference",
    keywords: "qoder alibaba ide",
  },
  {
    id: "devin",
    name: "Devin CLI",
    group: "Terminal agents",
    where: "~/.config/devin/mcp_config.json (Windows: %APPDATA%\\devin\\mcp_config.json) or .devin/mcp_config.json",
    how: "Run the CLI command, or add under mcpServers in the config file.",
    code: () =>
      [
        "# Devin CLI (user scope)",
        "devin mcp add -s user command-center -- npx -y command-center-agent-mcp",
        "",
        "# config: ~/.config/devin/mcp_config.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) =>
      [
        "devin mcp add -s user command-center --url " + ctx.mcpUrl + " --header \"Authorization: Bearer " + ctx.token + "\"",
        "",
        "# or in mcp_config.json:",
        json({
          mcpServers: {
            "command-center": { url: ctx.mcpUrl, transport: "http", headers: { Authorization: `Bearer ${ctx.token}` } },
          },
        }),
      ].join("\n"),
    note: "Older Devin versions (< v3000.3) keep mcpServers in config.json; newer ones use the dedicated mcp_config.json.",
    docs: "https://docs.devin.ai/cli/extensibility/mcp/configuration",
    keywords: "devin cognition",
  },
  {
    id: "command-code",
    name: "Command Code",
    group: "Terminal agents",
    where: "~/.commandcode/mcp.json (user) or .mcp.json in the project · CLI: cmd mcp add",
    how: "CLI: cmd mcp add --scope user command-center -- npx -y command-center-agent-mcp",
    code: () =>
      [
        "# Command Code CLI (user scope — available in every project)",
        "cmd mcp add --scope user command-center -- npx -y command-center-agent-mcp",
        "",
        "# equivalent ~/.commandcode/mcp.json entry",
        json({
          mcpServers: {
            "command-center": {
              transport: "stdio",
              enabled: true,
              command: "npx",
              args: ["-y", "command-center-agent-mcp"],
            },
          },
        }),
      ].join("\n"),
    remote: (ctx) =>
      [
        `cmd mcp add --scope user --transport http command-center ${ctx.mcpUrl} --header "Authorization: Bearer ${ctx.token}"`,
        "",
        "# or JSON:",
        json({
          mcpServers: {
            "command-center": {
              transport: "http",
              enabled: true,
              url: ctx.mcpUrl,
              headers: { Authorization: `Bearer ${ctx.token}` },
            },
          },
        }),
      ].join("\n"),
    note: "Inside a session run /mcp to see status. Existing Claude/Cursor/OpenCode MCP configs can be imported with /import claude, /import cursor, /import opencode…",
    docs: "https://commandcode.ai/docs/mcp",
    keywords: "commandcode command-code cmd",
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    group: "Terminal agents",
    where: "~/.hermes/config.yaml",
    how: "Add under mcp_servers, or use `hermes mcp add`.",
    code: () =>
      [
        "# ~/.hermes/config.yaml",
        "mcp_servers:",
        "  command-center:",
        '    command: "npx"',
        '    args: ["-y", "command-center-agent-mcp"]',
        "",
        "# or CLI",
        "hermes mcp add command-center --command npx --args -y command-center-agent-mcp",
      ].join("\n"),
    remote: (ctx) =>
      ["mcp_servers:", "  command-center:", `    url: "${ctx.mcpUrl}"`, "    headers:", `      Authorization: "Bearer ${ctx.token}"`].join("\n"),
    note: "Hermes also accepts url + headers entries for Streamable HTTP servers.",
    docs: "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp",
    keywords: "hermes nous",
  },
  {
    id: "amp",
    name: "Amp",
    group: "Terminal agents",
    where: "~/.config/amp/settings.json (user) · .amp/settings.json (workspace) · `amp mcp add`",
    how: "Run `amp mcp add command-center -- npx -y command-center-agent-mcp`.",
    code: () =>
      [
        "# Amp CLI",
        "amp mcp add command-center -- npx -y command-center-agent-mcp",
        "",
        "# or ~/.config/amp/settings.json",
        json({
          "amp.mcpServers": {
            "command-center": { command: "npx", args: ["-y", "command-center-agent-mcp"] },
          },
        }),
      ].join("\n"),
    remote: (ctx) =>
      json({
        "amp.mcpServers": {
          "command-center": { url: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Workspace-level servers (.amp/settings.json) need `amp mcp approve command-center` once.",
    docs: "https://ampcode.com/docs/customize/mcp",
    keywords: "amp sourcegraph",
  },
  {
    id: "goose",
    name: "Goose (Block)",
    group: "Terminal agents",
    where: "~/.config/goose/config.yaml · Windows: %APPDATA%\\Block\\goose\\config\\config.yaml",
    how: "Add the extension entry, or run `goose configure` → Add extension → Command-line extension.",
    code: () =>
      [
        "extensions:",
        "  command-center:",
        "    name: Command Center",
        "    type: stdio",
        "    cmd: npx",
        '    args: ["-y", "command-center-agent-mcp"]',
        "    enabled: true",
        "    timeout: 120",
      ].join("\n"),
    note: "Goose calls MCP servers \"extensions\". Remote entries use type: streamable_http with uri + headers instead.",
    docs: "https://block.github.io/goose/docs/getting-started/using-extensions",
    keywords: "goose block",
  },
  {
    id: "crush",
    name: "Crush (Charm)",
    group: "Terminal agents",
    where: "crush.json in the project, or ~/.config/crush/crush.json (global)",
    how: "Add under the top-level mcp key.",
    code: () =>
      json({
        $schema: "https://charm.land/crush.json",
        mcp: {
          "command-center": { type: "stdio", command: "npx", args: ["-y", "command-center-agent-mcp"] },
        },
      }),
    remote: (ctx) =>
      json({
        mcp: {
          "command-center": {
            type: "http",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "Crush defaults type to stdio; http and sse servers take a url. `crush mcp add` is also available.",
    docs: "https://crush.charm.land/configuration/mcp",
    keywords: "crush charm",
  },
  {
    id: "droid",
    name: "Factory Droid",
    group: "Terminal agents",
    where: "~/.factory/mcp.json (user) or .factory/mcp.json (project)",
    how: "Add under mcpServers, or run `droid mcp add`.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Project or ancestor-folder .factory/mcp.json is picked up automatically.",
    docs: "https://docs.factory.com/harness/mcp",
    keywords: "factory droid",
  },

  /* --------------------------------- AI IDEs -------------------------------- */
  {
    id: "antigravity",
    name: "Google Antigravity",
    group: "AI IDEs",
    where: "~/.gemini/config/mcp_config.json (Windows: %USERPROFILE%\\.gemini\\config\\mcp_config.json) · workspace: .agents/mcp_config.json",
    how: "CLI: agy mcp add command-center -- npx -y command-center-agent-mcp. App/IDE: MCP Servers → Add MCP Server, or edit mcp_config.json directly.",
    code: () =>
      [
        "# Antigravity CLI",
        "agy mcp add command-center -- npx -y command-center-agent-mcp",
        "",
        "# or ~/.gemini/config/mcp_config.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": { serverUrl: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Antigravity App, CLI and IDE all read the same global mcp_config.json; workspace configs stay blocked in Restricted Mode until you trust the folder.",
    docs: "https://antigravity.google/docs/mcp",
    keywords: "antigravity google agy gemini",
  },
  {
    id: "cursor",
    name: "Cursor",
    group: "AI IDEs",
    where: "~/.cursor/mcp.json (global) or .cursor/mcp.json in the project",
    how: "Add under mcpServers, or use Cursor Settings → MCP → Add new MCP server.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Cursor also supports variables like ${env:NAME} in headers/env.",
    docs: "https://cursor.com/docs/mcp",
    keywords: "cursor",
  },
  {
    id: "windsurf",
    name: "Windsurf",
    group: "AI IDEs",
    where: "Cascade → MCP → Open MCP config file (mcp_config.json; commonly ~/.codeium/windsurf/mcp_config.json)",
    how: "Paste under mcpServers and refresh in Cascade's MCP panel.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteServerUrl(ctx),
    note: "Windsurf (now part of Cognition/Devin) opens the right file for your version from the MCP panel — use that button if the path differs.",
    docs: "https://docs.windsurf.com/windsurf/mcp",
    keywords: "windsurf codeium cascade",
  },
  {
    id: "zed",
    name: "Zed",
    group: "AI IDEs",
    where: "settings.json → context_servers (~/.config/zed/settings.json, or Zed Settings → AI → MCP Servers → Add Server)",
    how: "Add under context_servers (Zed calls MCP servers context servers).",
    code: () =>
      json({
        context_servers: {
          "command-center": { command: "npx", args: ["-y", "command-center-agent-mcp"], env: {} },
        },
      }),
    remote: (ctx) =>
      json({
        context_servers: {
          "command-center": { url: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Remote headers may trigger Zed's OAuth prompt only when no Authorization header is set. Verify with the green dot in Settings → AI → MCP Servers.",
    docs: "https://zed.dev/docs/ai/mcp",
    keywords: "zed editor",
  },
  {
    id: "kiro",
    name: "Kiro (AWS)",
    group: "AI IDEs",
    where: "~/.kiro/settings/mcp.json (user) or .kiro/settings/mcp.json (workspace)",
    how: "Command Palette → “Kiro: Open user MCP config (JSON)” and paste under mcpServers.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    docs: "https://kiro.dev/docs/mcp/configuration/",
    keywords: "kiro aws",
  },
  {
    id: "trae",
    name: "Trae",
    group: "AI IDEs",
    where: "Settings → MCP → Add → Import JSON · project: .trae/mcp.json (enable Project MCP) · global: ~/.trae/mcp.json (Windows: %APPDATA%\\Trae\\mcp.json)",
    how: "Paste the JSON into Trae's mcp.json / Import JSON dialog.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Exact global path varies by Trae version (Settings → MCP → Add automatically opens the file Trae reads).",
    docs: "https://docs.trae.ai/ide/add-mcp-servers",
    keywords: "trae bytedance",
  },
  {
    id: "junie",
    name: "JetBrains Junie",
    group: "AI IDEs",
    where: ".junie/mcp/mcp.json (project) or ~/.junie/mcp/mcp.json (user)",
    how: "Create the file and add under mcpServers.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    docs: "https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html",
    keywords: "junie jetbrains intellij",
  },
  {
    id: "augment",
    name: "Augment Code",
    group: "AI IDEs",
    where: "~/.augment/settings.json → mcpServers · or Augment Settings Panel → MCP → Import from JSON",
    how: "Paste the mcpServers block, then check with /mcp.",
    code: () => standardJson(),
    note: "Augment stores MCP servers inside its general settings.json (not a standalone mcp.json).",
    docs: "https://docs.augmentcode.com/setup-augment/mcp",
    keywords: "augment",
  },
  {
    id: "warp",
    name: "Warp",
    group: "AI IDEs",
    where: "~/.warp/.mcp.json (global) or .warp/.mcp.json (project) · or Settings → Agents → MCP servers → + Add",
    how: "Paste under mcpServers, or add a CLI Server from the MCP servers panel.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    docs: "https://docs.warp.dev/guides/external-tools/using-mcp-servers-with-warp/",
    keywords: "warp terminal",
  },

  /* ---------------------------- VS Code extensions --------------------------- */
  {
    id: "kilo",
    name: "Kilo Code",
    group: "VS Code extensions",
    where: "~/.config/kilo/kilo.jsonc (global) · kilo.jsonc or .kilo/kilo.jsonc (project)",
    how: "Add under the top-level mcp key; legacy VS Code extension: Settings → Agent Behaviour → MCP Servers (writes mcp_settings.json).",
    code: () =>
      json({
        mcp: {
          "command-center": {
            type: "local",
            command: ["npx", "-y", "command-center-agent-mcp"],
            enabled: true,
          },
        },
      }),
    remote: (ctx) =>
      json({
        mcp: {
          "command-center": {
            type: "remote",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
            enabled: true,
          },
        },
      }),
    note: "On Windows use [\"cmd\", \"/c\", \"npx\", \"-y\", \"command-center-agent-mcp\"] in the command array. Older Kilo builds read mcpServers from mcp_settings.json — match your installed version.",
    docs: "https://kilo.ai/docs/automate/mcp/using-in-kilo-code",
    keywords: "kilo kilocode",
  },
  {
    id: "cline",
    name: "Cline",
    group: "VS Code extensions",
    where: "Cline panel → MCP Servers → Configure (cline_mcp_settings.json) · CLI: ~/.cline/data/settings/cline_mcp_settings.json",
    how: "Open the MCP settings file from Cline and paste under mcpServers.",
    code: () => standardJson(),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": {
            type: "streamableHttp",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "Cline's remote entries use type \"streamableHttp\".",
    docs: "https://docs.cline.bot/mcp/mcp-overview",
    keywords: "cline vs code",
  },
  {
    id: "roo",
    name: "Roo Code",
    group: "VS Code extensions",
    where: "Roo Code panel → MCP Servers → Edit Global MCP (mcp_settings.json) or Edit Project MCP (.roo/mcp.json)",
    how: "Paste under mcpServers in the file Roo opens.",
    code: () => standardJson(),
    remote: (ctx) =>
      json({
        mcpServers: {
          "command-center": {
            type: "streamable-http",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "Roo remote entries require type \"streamable-http\".",
    docs: "https://roocodeinc.github.io/Roo-Code/features/mcp/using-mcp-in-roo/",
    keywords: "roo roocode",
  },
  {
    id: "continue",
    name: "Continue",
    group: "VS Code extensions",
    where: "~/.continue/config.yaml (global) or .continue/mcpServers/*.yaml in the workspace",
    how: "Add a list item under mcpServers in config.yaml.",
    code: () =>
      [
        "# ~/.continue/config.yaml",
        "mcpServers:",
        "  - name: Command Center",
        "    type: stdio",
        "    command: npx",
        '    args: ["-y", "command-center-agent-mcp"]',
      ].join("\n"),
    remote: (ctx) =>
      [
        "mcpServers:",
        "  - name: Command Center",
        "    type: streamable-http",
        `    url: ${ctx.mcpUrl}`,
        "    requestOptions:",
        "      headers:",
        `        Authorization: "Bearer ${ctx.token}"`,
      ].join("\n"),
    note: "Continue uses a YAML list (not a map) with name/type per server.",
    docs: "https://docs.continue.dev/customize/deep-dives/mcp",
    keywords: "continue continue.dev",
  },
  {
    id: "copilot-vscode",
    name: "GitHub Copilot (VS Code)",
    group: "VS Code extensions",
    where: "Command Palette → “MCP: Add Server” (writes the right file for your VS Code version) · legacy: .vscode/mcp.json · newer Copilot harness: .mcp.json / $COPILOT_HOME/mcp-config.json",
    how: "Command Palette → “MCP: Add Server” → stdio → command npx, args -y command-center-agent-mcp. Or paste the JSON below in the file your VS Code uses.",
    code: () =>
      json({
        servers: {
          "command-center": {
            type: "stdio",
            command: "npx",
            args: ["-y", "command-center-agent-mcp"],
          },
        },
      }),
    remote: (ctx) =>
      json({
        servers: {
          "command-center": {
            type: "http",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "VS Code renamed/moved MCP config across 2025–2026 releases: the legacy .vscode/mcp.json uses the `servers` key shown here, while newer native destinations use `.mcp.json` with `mcpServers`. “MCP: Add Server” always targets the correct one.",
    docs: "https://code.visualstudio.com/docs/copilot/reference/mcp-configuration",
    keywords: "copilot vscode vs code github",
  },
  {
    id: "copilot-cli",
    name: "GitHub Copilot CLI",
    group: "VS Code extensions",
    where: "~/.copilot/mcp-config.json (user) · .mcp.json or .github/mcp.json (project)",
    how: "Add under mcpServers, or use `copilot mcp add`.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: ".vscode/mcp.json is not read by Copilot CLI; it uses the mcpServers shape shown here.",
    docs: "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
    keywords: "copilot cli github",
  },

  {
    id: "kimi-code",
    name: "Kimi Code CLI",
    group: "Terminal agents",
    where: "~/.kimi-code/mcp.json (or $KIMI_CODE_HOME/mcp.json) · project: .kimi-code/mcp.json",
    how: "Add under mcpServers, or run /mcp-config inside the TUI (and /mcp to check status).",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Entries with command are stdio; entries with url and no transport are HTTP. Project-level .kimi-code/mcp.json only loads in trusted workspaces.",
    docs: "https://kimi.com/code/docs/en/kimi-code-cli/customization/mcp.html",
    keywords: "kimi moonshot",
  },
  {
    id: "mistral-vibe",
    name: "Mistral Vibe (Code CLI / VS Code / Desktop)",
    group: "Terminal agents",
    where: "Vibe CLI config.toml → [[mcp_servers]] (written for you by `vibe mcp add`); /mcp add inside a session",
    how: "Run the Vibe CLI command once; the VS Code extension, Desktop and Web sessions share the same Vibe setup.",
    code: () =>
      [
        "# Vibe Code CLI (writes the user config.toml)",
        "vibe mcp add command-center --transport stdio --command npx --arg -y --arg command-center-agent-mcp",
        "",
        "# or append to config.toml",
        "[[mcp_servers]]",
        'name = "command-center"',
        'transport = "stdio"',
        'command = "npx"',
        'args = ["-y", "command-center-agent-mcp"]',
      ].join("\n"),
    remote: (ctx) =>
      [
        `vibe mcp add command-center --url ${ctx.mcpUrl} --header "Authorization: Bearer ${ctx.token}"`,
        "",
        "[[mcp_servers]]",
        'name = "command-center"',
        'transport = "streamable-http"',
        `url = "${ctx.mcpUrl}"`,
        "[mcp_servers.auth]",
        'type = "static"',
        `headers = { Authorization = "Bearer ${ctx.token}" }`,
      ].join("\n"),
    note: "Check status with /mcp inside a session. Some organisations can block MCP through admin config.",
    docs: "https://docs.mistral.ai/vibe/code/cli/mcp-servers",
    keywords: "mistral vibe",
  },
  {
    id: "iflow-cli",
    name: "iFlow CLI",
    group: "Terminal agents",
    where: "~/.iflow/settings.json → mcpServers (also ~/.iflow/mcp/config.json, project .iflow/mcp.json)",
    how: "Add under mcpServers (shared with the iFlow MCP marketplace).",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "iFlow CLI also reads Claude Desktop style MCP configs and has a one-click MCP market at platform.iflow.cn.",
    docs: "https://platform.iflow.cn/en/cli/examples/mcp",
    keywords: "iflow alibaba 心流",
  },
  {
    id: "grok-cli",
    name: "Grok CLI (xAI)",
    group: "Terminal agents",
    where: "MCP section of Grok's config.toml · also merges ~/.claude.json, .cursor/mcp.json and project .mcp.json",
    how: "Easiest: add the standard mcpServers entry to project .mcp.json or ~/.claude.json — Grok CLI reads them.",
    code: () =>
      [
        "// Project .mcp.json (also read by Grok CLI), or add to ~/.claude.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Priority: Grok config.toml > ~/.claude.json > .cursor/mcp.json > project .mcp.json. Compatibility with Claude/Cursor configs can be disabled in [compat.claude].",
    docs: "https://docs.x.ai/build/features/mcp-servers",
    keywords: "grok xai x.ai",
  },
  {
    id: "openhands",
    name: "OpenHands (Agent Canvas / CLI / Cloud)",
    group: "Terminal agents",
    where: "~/.openhands/mcp.json (CLI) · Agent Canvas: Customize → MCP Servers · Cloud: same settings page",
    how: "CLI: openhands mcp add command-center --transport stdio npx -- -y command-center-agent-mcp — or paste the JSON into ~/.openhands/mcp.json / the Canvas MCP settings.",
    code: () =>
      [
        "# OpenHands CLI",
        "openhands mcp add command-center --transport stdio npx -- -y command-center-agent-mcp",
        "",
        "# ~/.openhands/mcp.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) =>
      [
        `openhands mcp add command-center --transport http ${ctx.mcpUrl} --header "Authorization: Bearer ${ctx.token}"`,
        "",
        json({
          mcpServers: {
            "command-center": {
              type: "http",
              url: ctx.mcpUrl,
              headers: { Authorization: `Bearer ${ctx.token}` },
            },
          },
        }),
      ].join("\n"),
    note: "The old OpenHands CLI is in legacy maintenance; Agent Canvas (local app / Docker) is the maintained local experience and uses the same MCP servers via Customize → MCP Servers. Use /mcp in a conversation to check status.",
    docs: "https://docs.openhands.dev/openhands/usage/settings/mcp-settings",
    keywords: "openhands opendevin",
  },

  {
    id: "visual-studio",
    name: "Visual Studio (GitHub Copilot)",
    group: "AI IDEs",
    where: "<SolutionDir>\\.mcp.json · %USERPROFILE%\\.mcp.json · .vs\\mcp.json (Visual Studio only for this solution)",
    how: "Create .mcp.json in the solution folder (or user profile) and add the servers block; Visual Studio Copilot agent mode picks it up. The MCP server dialog can generate the file for you.",
    code: () =>
      json({
        servers: {
          "command-center": { type: "stdio", command: "npx", args: ["-y", "command-center-agent-mcp"] },
        },
      }),
    remote: (ctx) =>
      json({
        servers: {
          "command-center": { type: "http", url: ctx.mcpUrl, headers: { Authorization: `Bearer ${ctx.token}` } },
        },
      }),
    note: "Visual Studio uses the `servers` shape (like VS Code's classic mcp.json), not `mcpServers`.",
    docs: "https://learn.microsoft.com/en-us/visualstudio/ide/mcp-servers?view=visualstudio",
    keywords: "visual studio vs copilot microsoft",
  },
  {
    id: "jetbrains-ai",
    name: "JetBrains AI Assistant (IntelliJ, PyCharm, WebStorm, GoLand…)",
    group: "AI IDEs",
    where: "Settings | Tools | AI Assistant | Model Context Protocol (MCP) → Add",
    how: "Open the MCP settings, click Add, and paste the mcpServers JSON (or fill name/command/args).",
    code: () =>
      [
        "// Settings | Tools | AI Assistant | Model Context Protocol (MCP) → Add",
        standardJson(),
      ].join("\n"),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Works in every JetBrains IDE that ships the AI Assistant plugin (IntelliJ IDEA, PyCharm, WebStorm, GoLand, PhpStorm, RubyMine, CLion, Rider, DataGrip, RustRover, Android Studio, …). Junie also has its own MCP config — see the JetBrains Junie entry.",
    docs: "https://www.jetbrains.com/help/ai-assistant/mcp.html",
    keywords: "jetbrains intellij pycharm webstorm goland phpstorm android studio ai assistant",
  },
  {
    id: "xcode",
    name: "Xcode 26 (Coding Intelligence)",
    group: "AI IDEs",
    where: "Project `.mcp.json` in the repo root · agent config dirs under ~/Library/Developer/Xcode/CodingAssistant/",
    how: "Add a standard .mcp.json to the project root — the Claude Agent / Codex agents built into Xcode's coding intelligence read project MCP configs directly. Global configs live under ~/Library/Developer/Xcode/CodingAssistant/ClaudeAgentConfig/.claude (and the Codex equivalent).",
    code: () =>
      [
        "// <YourProject>/.mcp.json",
        standardJson(),
      ].join("\n"),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Xcode 26's built-in coding agents use Anthropic/OpenAI agent runtimes; in addition Xcode itself exposes an MCP server for external agents via `claude mcp add --transport stdio xcode -- xcrun mcpbridge`. Enable external-agent access in Xcode > Settings > Intelligence.",
    docs: "https://developer.apple.com/documentation/xcode/extending-and-customizing-agents",
    keywords: "xcode apple coding intelligence swift claude codex",
  },
  {
    id: "eclipse-copilot",
    name: "Eclipse (GitHub Copilot)",
    group: "AI IDEs",
    where: "GitHub Copilot for Eclipse → MCP settings (Preferences → GitHub Copilot → MCP servers)",
    how: "Add MCP servers in the Copilot Eclipse plugin preferences using the standard mcpServers JSON shape.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "GitHub Copilot for Eclipse has supported MCP since the August 2025 plugin releases (stdio + remote MCP servers).",
    docs: "https://docs.github.com/en/copilot",
    keywords: "eclipse github copilot",
  },

  {
    id: "forgecode",
    name: "ForgeCode (Forge)",
    group: "Terminal agents",
    where: "Forge config (run `forge` → MCP settings, or see the docs)",
    how: "Add a stdio MCP server: command npx, args -y command-center-agent-mcp (Forge supports MCP servers natively).",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "ForgeCode is an open-source terminal pair-programming agent with native MCP support; exact config keys follow its docs.",
    docs: "https://forgecode.dev",
    keywords: "forge forgecode",
  },
  {
    id: "autohand",
    name: "Autohand Code CLI",
    group: "Terminal agents",
    where: "Autohand MCP config (CLI + VS Code/Zed extension; see docs/mcp.md)",
    how: "Add a stdio MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Autohand CLI has a built-in MCP client; the same MCP config is read by its VS Code and Zed extensions.",
    docs: "https://github.com/autohandai/code-cli/blob/main/docs/mcp.md",
    keywords: "autohand",
  },
  {
    id: "adal",
    name: "AdaL CLI",
    group: "Terminal agents",
    where: "AdaL CLI MCP configuration (Claude Code-compatible)",
    how: "Add a stdio MCP server: command npx, args -y command-center-agent-mcp (AdaL is compatible with Claude Code skills/plugins and MCP).",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Self-evolving coding agent with full MCP support; check its docs for the exact config path.",
    docs: "https://github.com/SylphAI-Inc/adal-cli",
    keywords: "adal sylph",
  },
  {
    id: "claude-code-open",
    name: "Claude Code Open (OSS fork)",
    group: "Terminal agents",
    where: "Claude Code-compatible config (claude mcp add / .mcp.json)",
    how: "Use the Claude Code MCP config: claude mcp add command-center -- npx -y command-center-agent-mcp, or .mcp.json.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Open-source Claude Code-based CLI + web IDE with full MCP support; reads the same .mcp.json shape.",
    docs: "https://github.com/kill136/claude-code-open",
    keywords: "claude code open fork",
  },
  {
    id: "openclaw",
    name: "OpenClaw (self-hosted agent)",
    group: "Terminal agents",
    where: "OpenClaw gateway config (self-hosted, messaging connectors)",
    how: "Add Command Center as an MCP server in OpenClaw's MCP config (command npx, args -y command-center-agent-mcp).",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "OpenClaw is a self-hosted personal AI agent (WhatsApp/Telegram/Discord) with MCP tool support; configure MCP servers per its docs.",
    docs: "https://github.com/openclaw/openclaw",
    keywords: "openclaw clawdbot moltbot",
  },
  {
    id: "swarmclaw",
    name: "SwarmClaw (multi-agent runtime)",
    group: "Terminal agents",
    where: "SwarmClaw agent config (acts as MCP client AND MCP server)",
    how: "Add a stdio MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "Self-hosted multi-agent runtime connecting 23+ LLM providers to MCP servers; it can also expose its own agents as MCP tools.",
    docs: "https://github.com/swarmclawai/swarmclaw",
    keywords: "swarmclaw swarm",
  },

  /* ------------------------------- chat apps -------------------------------- */
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    group: "Chat & assistant apps",
    where: "macOS: ~/Library/Application Support/Claude/claude_desktop_config.json · Windows: %APPDATA%\\Claude\\claude_desktop_config.json",
    how: "Add under mcpServers and restart Claude Desktop (Settings → Developer → Edit Config opens the file).",
    code: () => standardJson(),
    note: "Remote servers are added through Settings → Connectors (custom connector URL); local stdio servers use the JSON above. Desktop Extensions (.mcpb) can also bundle a server.",
    docs: "https://modelcontextprotocol.io/quickstart/user",
    keywords: "claude desktop anthropic",
  },
  {
    id: "lm-studio",
    name: "LM Studio",
    group: "Chat & assistant apps",
    where: "LM Studio → Program / MCP settings → Edit mcp.json (commonly ~/.lmstudio/mcp.json)",
    how: "Add the mcpServers entry to mcp.json (LM Studio 0.3.17+ supports local and remote MCP servers) or use “Add to LM Studio”.",
    code: () => standardJson(),
    remote: (ctx) => standardRemoteUrl(ctx),
    note: "LM Studio follows Cursor's mcp.json notation; enable the server for your loaded model in the MCP panel.",
    docs: "https://lmstudio.ai/docs/app/mcp",
    keywords: "lm studio local llm",
  },
  {
    id: "jan",
    name: "Jan",
    group: "Chat & assistant apps",
    where: "Jan → Settings → MCP Servers (data folder mcp_config.json)",
    how: "Add MCP server in Settings: command npx, args -y command-center-agent-mcp — or paste the JSON.",
    code: () => standardJson(),
    note: "Jan is a local-first desktop chat app; exact menu labels vary slightly by version.",
    docs: "https://jan.ai/docs",
    keywords: "jan local llm",
  },
  {
    id: "cherry-studio",
    name: "Cherry Studio",
    group: "Chat & assistant apps",
    where: "Settings → MCP Servers → Add Server (stdio)",
    how: "Add a stdio server: command npx, args -y command-center-agent-mcp — or use the JSON import.",
    code: () => standardJson(),
    note: "Cherry Studio accepts the Claude/Cursor mcpServers JSON via “Import from JSON”.",
    docs: "https://docs.cherry-ai.com",
    keywords: "cherry studio",
  },
  {
    id: "chatbox",
    name: "Chatbox",
    group: "Chat & assistant apps",
    where: "Settings → MCP → Add MCP Server",
    how: "Add a stdio server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Chatbox AI desktop apps (Windows/macOS/Linux) support MCP tools per chat.",
    docs: "https://chatboxai.app/help-center",
    keywords: "chatbox",
  },
  {
    id: "5ire",
    name: "5ire",
    group: "Chat & assistant apps",
    where: "5ire → Tools → MCP → Add MCP Server",
    how: "Add the JSON entry or fill command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "5ire is an open-source desktop AI assistant / MCP client with local knowledge base support.",
    docs: "https://github.com/nanbingxyz/5ire",
    keywords: "5ire",
  },
  {
    id: "witsy",
    name: "Witsy",
    group: "Chat & assistant apps",
    where: "Witsy → Settings → MCP Servers",
    how: "Add a server with command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Witsy is a free open-source desktop AI assistant; MCP servers can be enabled per chat/agent.",
    docs: "https://github.com/nbonamy/witsy",
    keywords: "witsy",
  },
  {
    id: "librechat",
    name: "LibreChat",
    group: "Chat & assistant apps",
    where: "librechat.yaml → mcpServers",
    how: "Add an entry under mcpServers in librechat.yaml and restart LibreChat (self-hosted).",
    code: () =>
      [
        "# librechat.yaml",
        "mcpServers:",
        "  command-center:",
        '    command: "npx"',
        '    args: ["-y", "command-center-agent-mcp"]',
        "    timeout: 60000",
      ].join("\n"),
    note: "LibreChat self-hosted uses its own YAML MCP format; check your version's docs for optional fields (requires, serverInstructions, etc.).",
    docs: "https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/mcp_servers",
    keywords: "librechat",
  },
  {
    id: "lobechat",
    name: "LobeChat / LobeHub",
    group: "Chat & assistant apps",
    where: "LobeChat → Plugins / MCP marketplace → add custom MCP server",
    how: "Add a custom stdio MCP plugin: command npx, args -y command-center-agent-mcp (MCP servers can also be added as plugins).",
    code: () => standardJson(),
    note: "LobeHub offers a hosted MCP marketplace; for local Command Center use the stdio command or a remote URL reachable from LobeChat.",
    docs: "https://lobehub.com/docs/usage/plugins/mcp",
    keywords: "lobechat lobehub",
  },
  {
    id: "anythingllm",
    name: "AnythingLLM",
    group: "Chat & assistant apps",
    where: "Settings → Agent Skills / MCP Servers → Add",
    how: "Enable MCP support in AnythingLLM Desktop/Docker and add command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "MCP support is mainly available for AnythingLLM Agents; availability differs Desktop vs Docker builds.",
    docs: "https://docs.anythingllm.com",
    keywords: "anythingllm",
  },
  {
    id: "open-webui",
    name: "Open WebUI (via mcpo)",
    group: "Chat & assistant apps",
    where: "Run the mcpo bridge on the machine; then add it as a tool server in Open WebUI",
    how: "Open WebUI talks to MCP servers through the mcpo proxy (MCP → OpenAPI): start mcpo with the stdio command, then add its URL as a Tool Server in Open WebUI.",
    code: () =>
      [
        "# terminal (on the same machine as the engine)",
        "uvx mcpo --port 8000 -- npx -y command-center-agent-mcp",
        "",
        "# no uv?",
        "pip install mcpo && mcpo --port 8000 -- npx -y command-center-agent-mcp",
        "",
        "# then Open WebUI → Admin → Tools → add http://localhost:8000/command-center",
      ].join("\n"),
    note: "The bridge exposes each command as an OpenAPI tool endpoint. Use the engine's remote URL instead if you prefer.",
    docs: "https://github.com/open-webui/mcpo",
    keywords: "open webui mcpo",
  },
  {
    id: "raycast",
    name: "Raycast (AI MCP)",
    group: "Chat & assistant apps",
    where: "Raycast → AI → MCP servers (managed in Raycast settings)",
    how: "Add an MCP server with command npx, args -y command-center-agent-mcp (or paste the JSON).",
    code: () => standardJson(),
    note: "Raycast runs MCP servers locally as an MCP host; availability depends on your Raycast version/plan.",
    docs: "https://www.raycast.com/ai",
    keywords: "raycast",
  },

  /* --------------------------- editors & platforms -------------------------- */
  {
    id: "copilot-coding-agent",
    name: "GitHub Copilot coding agent (cloud)",
    group: "Editors & platforms",
    where: "GitHub repo → Settings → Copilot → Coding agent → MCP configuration (JSON)",
    how: "Paste an mcpServers block in the repository's Copilot coding agent MCP configuration. The cloud agent needs a URL it can reach — your local engine at 127.0.0.1 is only reachable through a tunnel you control.",
    code: (ctx) =>
      json({
        mcpServers: {
          "command-center": {
            type: "http",
            url: ctx.mcpUrl,
            headers: { Authorization: `Bearer ${ctx.token}` },
          },
        },
      }),
    note: "Cloud-only: without a public/secure tunnel the GitHub-hosted agent cannot reach your laptop's engine. For local work use Claude Code / Codex / Copilot in the IDE / Copilot CLI instead.",
    docs: "https://docs.github.com/en/copilot/how-tos/agents/copilot-coding-agent/extending-copilot-coding-agent-with-mcp",
    keywords: "github copilot cloud coding agent",
  },
  {
    id: "devin-cloud",
    name: "Devin (cloud app)",
    group: "Editors & platforms",
    where: "Devin app → Settings → MCP servers / MCP Marketplace",
    how: "Add a custom MCP server with the remote URL and Authorization header (or catalogue server). Devin Cloud needs a publicly reachable endpoint — use a tunnel to your local engine.",
    code: (ctx) =>
      [
        "# Devin Cloud MCP server (needs a reachable URL)",
        `URL:            ${ctx.mcpUrl}`,
        `Authorization:  Bearer ${ctx.token}`,
        "",
        "# For local sessions on your machine, use the Devin CLI entry instead.",
      ].join("\n"),
    note: "Devin's cloud sessions can only reach the internet, not 127.0.0.1; Devin CLI on your machine connects directly with no tunnel.",
    docs: "https://docs.devin.ai/work-with-devin/mcp",
    keywords: "devin cognition cloud",
  },
  {
    id: "mcphost",
    name: "MCPHost",
    group: "Chat & assistant apps",
    where: "MCPHost CLI with mcp.json (mcpServers)",
    how: "Add the mcpServers entry to your mcp.json and run mcphost -m <model> --config mcp.json.",
    code: () => standardJson(),
    note: "Minimal CLI MCP host for local LLMs (Ollama / OpenAI-compatible); docs list the exact config flags.",
    docs: "https://github.com/mark3labs/mcphost",
    keywords: "mcphost cli host",
  },
  {
    id: "y-cli",
    name: "y-cli",
    group: "Chat & assistant apps",
    where: "y-cli bot config (MCP client support, multiple servers)",
    how: "Add the mcpServers entry with command npx, args -y command-center-agent-mcp in y-cli's config.",
    code: () => standardJson(),
    note: "Tiny terminal chat app with MCP client support; see the repo for config file names.",
    docs: "https://github.com/luohy15/y-cli",
    keywords: "y-cli terminal chat",
  },
  {
    id: "aiaw",
    name: "AIaW",
    group: "Chat & assistant apps",
    where: "AIaW → Settings → MCP (web/desktop client)",
    how: "Add an MCP server in AIaW settings: command npx, args -y command-center-agent-mcp (remote URL also supported).",
    code: () => standardJson(),
    note: "Lightweight cross-platform AI chat client with full MCP support; release builds vary (desktop / web).",
    docs: "https://github.com/NitroRCr/AIaW",
    keywords: "aiaw",
  },
  {
    id: "agentone",
    name: "AgentOne",
    group: "Chat & assistant apps",
    where: "AgentOne → Settings → MCP servers",
    how: "Add a user MCP server in AgentOne (desktop agent): command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "AgentOne adds user MCP servers on top of its built-in connectors; desktop app for Windows/macOS/Linux.",
    docs: "https://github.com/AgentOne-Dev/agent-one-public",
    keywords: "agentone",
  },
  {
    id: "argo",
    name: "Argo-LocalAI",
    group: "Chat & assistant apps",
    where: "Argo → MCP management (desktop app)",
    how: "Add an MCP tool with command npx, args -y command-center-agent-mcp and enable it for your agent.",
    code: () => standardJson(),
    note: "Local/cloud LLM agent builder with RAG and MCP tools; per-agent tool toggles.",
    docs: "https://github.com/xark-argo/argo",
    keywords: "argo localai",
  },
  {
    id: "seekchat",
    name: "SeekChat",
    group: "Chat & assistant apps",
    where: "SeekChat → MCP settings",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "AI chat app with MCP tool execution.",
    docs: "https://github.com/seek-chat/seekchat",
    keywords: "seekchat",
  },
  {
    id: "hyperchat",
    name: "HyperChat",
    group: "Chat & assistant apps",
    where: "HyperChat → MCP settings",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Cross-platform AI chat client with MCP support.",
    docs: "https://github.com/BigSweetPotatoStudio/HyperChat",
    keywords: "hyperchat",
  },
  {
    id: "nextchat",
    name: "NextChat",
    group: "Chat & assistant apps",
    where: "NextChat MCP settings",
    how: "Add an MCP server (command npx, args -y command-center-agent-mcp) in NextChat's MCP/plugin settings.",
    code: () => standardJson(),
    note: "NextChat (ChatGPT-Next-Web) added MCP client support in newer releases.",
    docs: "https://github.com/ChatGPTNextWeb/NextChat",
    keywords: "nextchat",
  },
  {
    id: "memex",
    name: "Memex",
    group: "Chat & assistant apps",
    where: "Memex MCP settings",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Browser-extension / desktop AI agent workspace with MCP support.",
    docs: "https://github.com/memextech/memex",
    keywords: "memex",
  },
  {
    id: "flujo",
    name: "FLUJO",
    group: "Chat & assistant apps",
    where: "FLUJO → MCP servers",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Open-source LLM workflow + MCP playground for desktop/web.",
    docs: "https://github.com/mcpso/flujo",
    keywords: "flujo workflow",
  },
  {
    id: "eechat",
    name: "eechat",
    group: "Chat & assistant apps",
    where: "eechat → MCP",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Open-source desktop AI chat app with MCP support (Windows/macOS/Linux).",
    docs: "https://github.com/Lucassssss/eechat",
    keywords: "eechat",
  },
  {
    id: "chatmcp",
    name: "ChatMCP",
    group: "Chat & assistant apps",
    where: "ChatMCP → Settings → MCP Servers",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Open-source desktop MCP chat client (Dart/Flutter).",
    docs: "https://github.com/daodao97/chatmcp",
    keywords: "chatmcp",
  },
  {
    id: "deepchat",
    name: "DeepChat",
    group: "Chat & assistant apps",
    where: "DeepChat → MCP settings",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Cross-platform AI chat app with MCP tool support.",
    docs: "https://github.com/ThinkInAIXYZ/deep-chat",
    keywords: "deepchat",
  },
  {
    id: "dolphin-mcp",
    name: "Dolphin-MCP",
    group: "Chat & assistant apps",
    where: "Dolphin-MCP CLI (MCP client for local models; mcpo / chat)",
    how: "Run the app with command npx, args -y command-center-agent-mcp as its MCP server.",
    code: () => standardJson(),
    note: "Dolphin-MCP is an MCP client CLI/GUI for local models; pass servers per its README.",
    docs: "https://github.com/cognitivecomputations/dolphin-mcp",
    keywords: "dolphin mcp",
  },
  {
    id: "boltai",
    name: "BoltAI (macOS)",
    group: "Chat & assistant apps",
    where: "BoltAI → Settings → MCP servers",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp (BoltAI can import Claude/Cursor configs).",
    code: () => standardJson(),
    note: "BoltAI is a paid macOS AI chat client with MCP tool calling and config import.",
    docs: "https://boltai.com",
    keywords: "boltai macos",
  },
  {
    id: "enconvo",
    name: "Enconvo (macOS)",
    group: "Chat & assistant apps",
    where: "Enconvo → MCP settings (Agent Launcher)",
    how: "Add an MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "macOS AI agent launcher with 150+ built-in tools and MCP support.",
    docs: "https://github.com/Enconvo",
    keywords: "enconvo macos",
  },
  {
    id: "msty",
    name: "Msty Studio",
    group: "Chat & assistant apps",
    where: "Msty → Tools / MCP servers",
    how: "Add a local MCP server: command npx, args -y command-center-agent-mcp.",
    code: () => standardJson(),
    note: "Local-first AI desktop app; MCP/tool support depends on your Msty Studio version.",
    docs: "https://msty.app",
    keywords: "msty",
  },
  {
    id: "typingmind",
    name: "TypingMind",
    group: "Chat & assistant apps",
    where: "TypingMind → Plugins / MCP integrations",
    how: "Connect the remote HTTP endpoint or an MCP plugin pointing at command-center-agent-mcp.",
    code: (ctx) => [
      "# TypingMind runs in the browser/desktop app on another machine or same laptop:",
      "# add a remote MCP server or plugin for:",
      `URL:            ${ctx.mcpUrl}`,
      `Authorization:  Bearer ${ctx.token}`,
    ].join("\n"),
    note: "TypingMind is a web/desktop chat UI; for a local engine on your laptop use the stdio bridge only if your TypingMind build supports local MCP, otherwise expose the engine over a tunnel HTTPS URL and use the remote endpoint.",
    docs: "https://www.typingmind.com/mcp",
    keywords: "typingmind",
  },
  {
    id: "taskade",
    name: "Taskade",
    group: "Chat & assistant apps",
    where: "Taskade → AI agents / MCP servers",
    how: "Add a remote MCP server (Taskade connects to MCP servers from the cloud — expose your engine via a tunnel URL).",
    code: (ctx) => [
      "# Taskade connects from its cloud to MCP servers:",
      `URL:            ${ctx.mcpUrl}`,
      `Authorization:  Bearer ${ctx.token}`,
    ].join("\n"),
    note: "Taskade is an AI-native workspace (web/desktop/mobile). For your local engine, use a reachable HTTPS/tunnel URL.",
    docs: "https://www.taskade.com",
    keywords: "taskade",
  },
  {
    id: "mindpal",
    name: "MindPal",
    group: "Chat & assistant apps",
    where: "MindPal → agent tools → MCP servers",
    how: "Add a remote MCP server pointing at your engine (use an HTTPS tunnel URL for cloud-hosted agents).",
    code: (ctx) => [`URL: ${ctx.mcpUrl}`, `Authorization: Bearer ${ctx.token}`].join("\n"),
    note: "MindPal is a cloud no-code agent builder that can connect MCP servers over HTTP.",
    docs: "https://mindpal.io",
    keywords: "mindpal",
  },
  {
    id: "runbear",
    name: "Runbear",
    group: "Chat & assistant apps",
    where: "Runbear → MCP integrations (Slack / Teams / HubSpot)",
    how: "Connect a remote MCP server over SSE/HTTP; use a tunnel URL for your local engine.",
    code: (ctx) => [`URL: ${ctx.mcpUrl}`, `Authorization: Bearer ${ctx.token}`].join("\n"),
    note: "Team chat assistants with remote MCP support.",
    docs: "https://runbear.io",
    keywords: "runbear slack",
  },
  {
    id: "chainlit",
    name: "Chainlit (Python framework)",
    group: "Chat & assistant apps",
    where: "Your Chainlit app (Python) — connect an MCP client",
    how: "Use the MCP Python SDK / FastMCP client in your Chainlit app to spawn npx -y command-center-agent-mcp or call the HTTP endpoint.",
    code: () =>
      [
        "# Python (FastMCP client example)",
        "from fastmcp import Client",
        'async with Client({"command": "npx", "args": ["-y", "command-center-agent-mcp"]}) as client:',
        "    tools = await client.list_tools()",
      ].join("\n"),
    note: "Chainlit is a framework for building chat apps; MCP support is via the Python MCP/FastMCP client.",
    docs: "https://github.com/Chainlit/chainlit",
    keywords: "chainlit python",
  },
  {
    id: "langbot",
    name: "LangBot",
    group: "Chat & assistant apps",
    where: "LangBot → MCP servers",
    how: "Add an MCP server (stdio command npx, args -y command-center-agent-mcp) in LangBot's plugin/MCP settings.",
    code: () => standardJson(),
    note: "Open-source LLM chatbot platform for messaging apps with MCP support.",
    docs: "https://github.com/langgenius/langbot",
    keywords: "langbot",
  },
  {
    id: "astrbot",
    name: "AstrBot",
    group: "Chat & assistant apps",
    where: "AstrBot WebUI → MCP servers",
    how: "Add an MCP server (command npx, args -y command-center-agent-mcp).",
    code: () => standardJson(),
    note: "Multi-platform LLM chatbot framework with MCP server support.",
    docs: "https://github.com/AstrBotDevs/AstrBot",
    keywords: "astrbot",
  },
  {
    id: "generic-stdio",
    name: "Any other MCP client (stdio)",
    group: "Editors & platforms",
    where: "Your client's MCP config (JSON), e.g. mcpServers / servers / extensions",
    how: "Use the stdio command npx -y command-center-agent-mcp in the standard mcpServers shape and adapt the key names if your client is different.",
    code: () => standardJson(),
    note: WIN_NOTE,
    docs: "https://modelcontextprotocol.io",
    keywords: "generic other mcp client stdio",
  },
  {
    id: "generic-http",
    name: "Remote HTTP / no MCP support (Aider, scripts…)",
    group: "Editors & platforms",
    where: "Any client that can call HTTP (or has remote MCP support)",
    how: "Use the Streamable HTTP endpoint with the workspace token, or the plain-HTTP section of the setup prompt.",
    code: (ctx) =>
      [
        "# Streamable HTTP MCP (POST JSON-RPC 2.0)",
        `URL:            ${ctx.mcpUrl}`,
        `Authorization:  Bearer ${ctx.token}`,
        "",
        "# quick check",
        `curl -sS "${ctx.mcpUrl}" -H "Authorization: Bearer ${ctx.token}" -H "Content-Type: application/json" \\`,
        `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      ].join("\n"),
    note: "Aider has no built-in MCP client; its shell tool can curl the endpoint, or run Aider through an MCP-capable harness. The engine must be running for remote HTTP (the stdio wrapper starts it automatically).",
    docs: "https://modelcontextprotocol.io/specification/2025-03-26/basic/transports",
    keywords: "aider http remote curl generic",
  },
];

export const HARNESS_GROUPS: HarnessGroup[] = ["Terminal agents", "AI IDEs", "VS Code extensions", "Editors & platforms", "Chat & assistant apps"];

const PROMPT_EXCLUDE = new Set(["copilot-coding-agent", "devin-cloud"]);

/** Compact list for the one-paste prompt (one line per harness an agent could be running in). */
export function harnessPromptLines(): string[] {
  return HARNESSES.filter(
    (h) => !h.id.startsWith("generic-") && h.group !== "Chat & assistant apps" && !PROMPT_EXCLUDE.has(h.id),
  ).map((h) => `- ${h.name}: ${h.where.split(" · ")[0]} — ${h.how.replace(/\n/g, " ")}`);
}
