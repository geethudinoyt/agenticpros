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

export type HarnessGroup = "Terminal agents" | "AI IDEs" | "VS Code extensions" | "Editors & platforms";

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

  /* --------------------------- editors & platforms -------------------------- */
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

export const HARNESS_GROUPS: HarnessGroup[] = ["Terminal agents", "AI IDEs", "VS Code extensions", "Editors & platforms"];

/** Compact list for the one-paste prompt (one line per harness). */
export function harnessPromptLines(): string[] {
  return HARNESSES.filter((h) => !h.id.startsWith("generic-")).map((h) => `- ${h.name}: ${h.where.split(" · ")[0]} — ${h.how.replace(/\n/g, " ")}`);
}
