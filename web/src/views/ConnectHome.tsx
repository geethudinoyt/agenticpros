import { useEffect, useRef, useState } from "react";
import { API_BASE, api } from "../api";
import { IconActivity, IconAlert, IconBots, IconCheck, IconCopy, IconPlug, IconShield } from "../icons";
import { copyText } from "../utils";

export type EngineState = "probing" | "offline" | "forbidden" | "error";

export function ConnectHome({
  message,
  onToken,
}: {
  message: string;
  onToken: (token: string, fromLocal?: boolean) => void;
}) {
  const [engine, setEngine] = useState<EngineState>("probing");
  const [engineMsg, setEngineMsg] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [value, setValue] = useState("");
  const [copied, setCopied] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const command = "npm run dev";

  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    const probe = async () => {
      const res = await api.localSession();
      if (stop) return;
      if (res.status === "ok") {
        onTokenRef.current(res.data.token, true);
        return;
      }
      setEngine(res.status === "offline" ? "offline" : res.status === "forbidden" ? "forbidden" : "error");
      setEngineMsg(
        res.status === "error"
          ? res.message
          : res.status === "forbidden"
            ? "The engine answered, but this dashboard origin is not allowed to read the local session."
            : "",
      );
      timer = window.setTimeout(probe, 2500);
    };
    void probe();
    return () => {
      stop = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [retryTick]);

  async function copyCommand() {
    if (await copyText(command)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  return (
    <div className="home">
      <div className="home-inner">
        <header className="home-head">
          <div className="brand-lockup">
            <div className="brand-mark brand-mark-lg" aria-hidden="true">
              <span />
            </div>
            <div className="brand-text">
              <strong>Command Center</strong>
              <span>Agent progress, verified</span>
            </div>
          </div>
          <span className={`home-status home-status-${engine}`}>
            <i />
            {engine === "offline"
              ? "Waiting for local engine"
              : engine === "forbidden"
                ? "Engine found · origin blocked"
                : engine === "error"
                  ? "Engine responded unusually"
                  : "Connecting to local engine…"}
          </span>
        </header>

        <section className="home-hero">
          <div className="home-copy">
            <span className="home-eyebrow">Local engine · MCP native · private by default</span>
            <h1>
              Your agents&apos; command center,
              <br />
              running on your own machine.
            </h1>
            <p>
              This page is only the view. The database, MCP server and tokens live in a small engine on
              your computer at <code>{API_BASE}</code> — and this page finds it automatically. No
              account, no token to paste.
            </p>
            <ul className="home-feats">
              <li>
                <IconBots size={15} />
                <div>
                  <strong>Any MCP agent</strong>
                  <span>
                    Claude Code, OpenCode, Codex, Cursor or tomorrow&apos;s harness — one setup prompt
                    connects them all.
                  </span>
                </div>
              </li>
              <li>
                <IconShield size={15} />
                <div>
                  <strong>Claimed vs verified</strong>
                  <span>Agents report tasks and evidence; the engine computes progress. You verify.</span>
                </div>
              </li>
              <li>
                <IconActivity size={15} />
                <div>
                  <strong>Sessions &amp; rate limits</strong>
                  <span>
                    See parallel agents across projects and exactly when a rate-limited session resumes.
                  </span>
                </div>
              </li>
            </ul>
          </div>

          <div className="card home-engine">
            <div className="he-head">
              <span className="he-badge">
                <IconPlug size={15} />
              </span>
              <div>
                <strong>Start the local engine</strong>
                <span>One command · runs until you stop it</span>
              </div>
            </div>
            <div className="he-cmd">
              <code>{command}</code>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyCommand()}>
                {copied ? <IconCheck size={13} /> : <IconCopy size={13} />} {copied ? "Copied" : "Copy"}
              </button>
            </div>
            <p className="he-note">
              {engine === "offline" ? (
                <>
                  Looking for <code>{API_BASE}</code> every few seconds — this page switches to your
                  dashboard the moment the engine is up. If your browser asked to let this site access
                  devices on your local network and it was blocked, open the site settings (icon left of
                  the address bar) → allow <b>Local network access</b>, then press{" "}
                  <b>Retry now</b>.
                </>
              ) : engine === "forbidden" ? (
                <>
                  {engineMsg} Restart the engine with{" "}
                  <code>DASHBOARD_ORIGIN={window.location.origin}</code> in its environment.
                </>
              ) : engine === "error" ? (
                <>
                  {engineMsg} Update the engine, or use a workspace token below.
                </>
              ) : (
                <>
                  Probing <code>{API_BASE}</code>…
                </>
              )}
            </p>
            <ol className="he-steps">
              <li>
                <span className="step-n">1</span>
                <div>
                  <strong>Start the engine</strong>
                  <p>
                    From this repo: <code>npm run dev</code>. Or install the MCP in any agent —{" "}
                    <code>npx -y command-center-agent-mcp</code> — and it starts the engine for you.
                  </p>
                </div>
              </li>
              <li>
                <span className="step-n">2</span>
                <div>
                  <strong>This page connects itself</strong>
                  <p>
                    It keeps probing and opens the dashboard without asking for a token. If your browser
                    asks to access devices on your local network, click <b>Allow</b> — that is how the
                    hosted page reaches your engine at <code>127.0.0.1</code>.
                  </p>
                </div>
              </li>
              <li>
                <span className="step-n">3</span>
                <div>
                  <strong>Copy the agent prompt</strong>
                  <p>Hand it to any AI agent from the Overview — it sets itself up and starts tracking.</p>
                </div>
              </li>
            </ol>
            <div className="he-foot">
              <span className="live-ind">
                <i /> Auto-retrying
              </span>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setEngine("probing");
                  setRetryTick((t) => t + 1);
                }}
              >
                Retry now
              </button>
            </div>
          </div>
        </section>

        {message && (
          <div className="notice notice-amber home-authmsg">
            <IconAlert size={15} />
            <div>{message}</div>
          </div>
        )}

        <section className="home-manual-wrap">
          <button
            type="button"
            className="home-manual-toggle"
            onClick={() => setManualOpen((o) => !o)}
            aria-expanded={manualOpen}
          >
            {manualOpen ? "Hide" : "Already have a workspace token or a hosted engine?"}
          </button>
          {manualOpen && (
            <div className="card card-pad home-manual">
              <p>
                For self-hosted engines: paste a workspace token, or load this page with{" "}
                <code>?api=https://your-engine.example</code>. The local engine never needs this.
              </p>
              <form
                className="auth-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (value.trim()) onToken(value.trim());
                }}
              >
                <input
                  className="input"
                  type="password"
                  placeholder="Workspace token (cc_…)"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                  aria-label="Workspace token"
                />
                <button className="btn btn-primary" type="submit" disabled={value.trim().length === 0}>
                  Use token
                </button>
              </form>
            </div>
          )}
        </section>

        <footer className="home-foot">
          Command Center · the hosted page is only a viewer — every project, token and session lives in
          your local engine.
        </footer>
      </div>
    </div>
  );
}
