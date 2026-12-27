/**
 * Web Push (VAPID) for the paired phone — optional "closed browser" notifications.
 *
 * Everything stays local on the laptop: VAPID keys and subscriptions are JSON files next to the
 * engine database. Delivery goes through the browser vendor's push relay (FCM for Chrome on
 * Android), which only ever sees an encrypted payload addressed to the phone's subscription.
 * Works only when the phone page is opened over HTTPS (e.g. PUBLIC_URL tunnel), because browsers
 * require a secure context for service workers + push subscriptions.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as webpush from "web-push";

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  workspaceId: string;
  createdAt: string;
}

export interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
}

export interface SendResult {
  sent: number;
  removed: number;
  failed: number;
}

export interface PushSubscriptionLike {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Injected in tests; defaults to web-push's real sender. */
export type PushSender = (
  subscription: PushSubscriptionLike,
  payload: string,
  options: { TTL: number; urgency: "high" | "normal" | "low" },
) => Promise<unknown>;

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

export class PushService {
  publicKey = "";
  private keys: VapidKeys | null = null;
  private subscriptions: PushSubscriptionRecord[] = [];
  private readonly vapidFile: string;
  private readonly subsFile: string;

  constructor(
    private readonly dataDir: string,
    private readonly sendFn: PushSender = (sub, payload, options) =>
      webpush.sendNotification(
        { endpoint: sub.endpoint, keys: sub.keys },
        payload,
        options,
      ) as Promise<unknown>,
  ) {
    this.vapidFile = join(dataDir, "vapid-keys.json");
    this.subsFile = join(dataDir, "push-subscriptions.json");
  }

  init(): void {
    mkdirSync(this.dataDir, { recursive: true });
    if (existsSync(this.vapidFile)) {
      try {
        const saved = JSON.parse(readFileSync(this.vapidFile, "utf8")) as VapidKeys;
        if (saved.publicKey && saved.privateKey) this.keys = saved;
      } catch {
        /* corrupt file — regenerate below */
      }
    }
    if (!this.keys) {
      this.keys = webpush.generateVAPIDKeys() as VapidKeys;
      writeFileSync(this.vapidFile, `${JSON.stringify(this.keys, null, 2)}\n`, "utf8");
    }
    webpush.setVapidDetails("mailto:command-center@localhost", this.keys.publicKey, this.keys.privateKey);
    this.publicKey = this.keys.publicKey;
    if (existsSync(this.subsFile)) {
      try {
        const saved = JSON.parse(readFileSync(this.subsFile, "utf8")) as PushSubscriptionRecord[];
        if (Array.isArray(saved)) {
          this.subscriptions = saved.filter(
            (s) => s && typeof s.endpoint === "string" && s.keys?.p256dh && s.keys?.auth,
          );
        }
      } catch {
        this.subscriptions = [];
      }
    }
  }

  private persist(): void {
    writeFileSync(this.subsFile, `${JSON.stringify(this.subscriptions, null, 2)}\n`, "utf8");
  }

  count(): number {
    return this.subscriptions.length;
  }

  countForWorkspace(workspaceId: string): number {
    return this.subscriptions.filter((s) => s.workspaceId === workspaceId).length;
  }

  workspaceIds(): string[] {
    return [...new Set(this.subscriptions.map((s) => s.workspaceId))];
  }

  addSubscription(workspaceId: string, raw: unknown): number {
    const sub = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
    if (typeof sub?.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint)) {
      throw new Error("subscription.endpoint must be an https URL");
    }
    if (typeof sub.keys?.p256dh !== "string" || typeof sub.keys?.auth !== "string") {
      throw new Error("subscription.keys.p256dh and keys.auth are required");
    }
    const record: PushSubscriptionRecord = {
      endpoint: sub.endpoint,
      keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
      workspaceId,
      createdAt: new Date().toISOString(),
    };
    // Same endpoint or same browser key pair = the same device re-subscribing; replace, don't duplicate.
    this.subscriptions = this.subscriptions.filter(
      (s) => s.endpoint !== record.endpoint && !(s.workspaceId === workspaceId && s.keys.p256dh === record.keys.p256dh),
    );
    this.subscriptions.push(record);
    this.persist();
    return this.subscriptions.length;
  }

  removeSubscription(endpoint: string): number {
    this.subscriptions = this.subscriptions.filter((s) => s.endpoint !== endpoint);
    this.persist();
    return this.subscriptions.length;
  }

  async send(payload: PushPayload, workspaceId?: string): Promise<SendResult> {
    const targets = this.subscriptions.filter((s) => !workspaceId || s.workspaceId === workspaceId);
    const result: SendResult = { sent: 0, removed: 0, failed: 0 };
    const body = JSON.stringify({ url: "/phone", ...payload });
    let removed = false;
    for (const sub of targets) {
      try {
        await this.sendFn({ endpoint: sub.endpoint, keys: sub.keys }, body, { TTL: 3600, urgency: "high" });
        result.sent += 1;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) {
          this.subscriptions = this.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
          removed = true;
          result.removed += 1;
        } else {
          result.failed += 1;
        }
      }
    }
    if (removed) this.persist();
    return result;
  }
}
