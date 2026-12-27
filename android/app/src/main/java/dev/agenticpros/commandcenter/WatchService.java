package dev.agenticpros.commandcenter;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Foreground service that keeps a quiet, persistent connection to the user's own Command Center
 * engine and posts native Android notifications when something needs the user:
 * approvals, rate limits, completed projects, agent replies/acks and stale working agents.
 *
 * Everything is local: the service only talks to the engine URL the user paired with, using the
 * phone token issued by that engine. No push relay or cloud service is involved.
 */
public class WatchService extends Service {

    /** True while the service exists in this process (used by MainActivity to avoid duplicate starts). */
    public static volatile boolean running = false;

    public static final String ACTION_START = "dev.agenticpros.commandcenter.action.START";
    public static final String ACTION_STOP = "dev.agenticpros.commandcenter.action.STOP";
    public static final String ACTION_RESOLVE = "dev.agenticpros.commandcenter.action.RESOLVE";
    public static final String EXTRA_DECISION_ID = "decisionId";
    public static final String EXTRA_STATUS = "status";

    public static final String PREFS = "command_center_native";
    private static final String CHANNEL_WATCH = "cc_watch";
    private static final String CHANNEL_ALERTS = "cc_alerts";
    private static final int NOTIF_WATCH = 1001;
    private static final int NOTIF_REPAIR = 1002;
    private static final int ALERT_ID = 1;
    private static final long POLL_SECONDS = 3;
    private static final String GROUP_ALERTS = "dev.agenticpros.commandcenter.ALERTS";

    private SharedPreferences prefs;
    private NotificationManager nm;
    private ScheduledExecutorService scheduler;
    private volatile JSONObject lastState;
    private volatile boolean resolving;

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createChannels();
    }

    private void createChannels() {
        NotificationChannel watch = new NotificationChannel(CHANNEL_WATCH, "Watching status", NotificationManager.IMPORTANCE_LOW);
        watch.setDescription("Quiet ongoing notification while Command Center watches your agents.");
        watch.setShowBadge(false);
        watch.setSound(null, null);
        nm.createNotificationChannel(watch);

        NotificationChannel alerts = new NotificationChannel(CHANNEL_ALERTS, "Agent alerts", NotificationManager.IMPORTANCE_HIGH);
        alerts.setDescription("Approvals, agent replies and acknowledgements, completed projects, rate limits and stalled agents.");
        alerts.enableVibration(true);
        alerts.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(alerts);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            prefs.edit().putBoolean("watching", false).apply();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }
        ensureStarted();
        if (scheduler == null || scheduler.isShutdown()) {
            scheduler = Executors.newSingleThreadScheduledExecutor();
            scheduler.scheduleWithFixedDelay(this::pollOnce, 0, POLL_SECONDS, TimeUnit.SECONDS);
        }
        if (ACTION_RESOLVE.equals(action) && intent != null) {
            String decisionId = intent.getStringExtra(EXTRA_DECISION_ID);
            String status = intent.getStringExtra(EXTRA_STATUS);
            if (decisionId != null && status != null) submitResolve(decisionId, status);
        }
        return START_STICKY;
    }

    private void ensureStarted() {
        Notification n = buildWatchNotification("Starting...", "Connecting to your engine");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_WATCH, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIF_WATCH, n);
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private boolean hasNotifPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            return checkSelfPermission("android.permission.POST_NOTIFICATIONS") == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private String baseUrl() {
        return prefs.getString("base_url", "").trim();
    }

    private String token() {
        return prefs.getString("phone_token", "").trim();
    }

    /* ---------------------------------- polling ---------------------------------- */

    private void pollOnce() {
        String base = baseUrl();
        String token = token();
        if (base.isEmpty() || token.isEmpty()) {
            stopSelf();
            return;
        }
        // If the user revoked notification permission, keep the foreground service quiet and do not
        // advance the snapshot, so alerts are delivered once permission is granted again.
        if (!hasNotifPermission()) return;

        HttpURLConnection con = null;
        try {
            con = open(base + "/api/phone/state", "GET", token);
            int code = con.getResponseCode();
            if (code == 401) {
                handleUnauthorized();
                return;
            }
            if (code != 200) throw new IOException("HTTP " + code);
            String body = readStream(con.getInputStream());
            JSONObject state = new JSONObject(body);
            lastState = state;
            processState(state);
        } catch (Exception e) {
            updateWatchNotification("Reconnecting to engine...", "Check that your computer is awake and Command Center is running.");
        } finally {
            if (con != null) con.disconnect();
        }
    }

    private void handleUnauthorized() {
        prefs.edit().remove("phone_token").putString("snapshot", "").apply();
        Intent open = new Intent(this, MainActivity.class);
        open.setAction(MainActivity.ACTION_REPAIR);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 909, open, piFlags);
        Notification n = new Notification.Builder(this, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_cc)
                .setColor(0xFFA5B4FF)
                .setContentTitle("Pairing expired")
                .setContentText("This phone is no longer paired. Tap to pair it again.")
                .setStyle(new Notification.BigTextStyle().bigText("The engine no longer recognizes this phone (it may have restarted or you unpaired it). Tap to pair again with a fresh code from the dashboard."))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setCategory(Notification.CATEGORY_ERROR)
                .build();
        nm.notify("repair", ALERT_ID, n);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private HttpURLConnection open(String url, String method, String token) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setRequestMethod(method);
        con.setConnectTimeout(4500);
        con.setReadTimeout(4500);
        con.setRequestProperty("x-phone-token", token);
        con.setRequestProperty("accept", "application/json");
        con.setUseCaches(false);
        return con;
    }

    private static String readStream(InputStream in) throws IOException {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            char[] buf = new char[4096];
            int n;
            while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
        }
        return sb.toString();
    }

    /* -------------------------------- state diffing ------------------------------- */

    private void processState(JSONObject state) throws Exception {
        JSONObject current = buildSnapshot(state);
        JSONObject previous = loadSnapshot();
        if (previous == null) {
            // First successful poll: remember where we are without replaying old history.
            saveSnapshot(current);
            updateWatchCard(state);
            return;
        }
        notifyDiff(state, previous, current);
        saveSnapshot(current);
        updateWatchCard(state);
    }

    private JSONObject buildSnapshot(JSONObject state) throws Exception {
        JSONObject snap = new JSONObject();
        snap.put("decisions", idsOf(state.optJSONArray("pendingDecisions")));

        JSONArray rates = new JSONArray();
        JSONArray rl = state.optJSONArray("rateLimited");
        if (rl != null) {
            for (int i = 0; i < rl.length(); i++) {
                JSONObject r = rl.getJSONObject(i);
                rates.put(rateKey(r));
            }
        }
        snap.put("rates", rates);

        JSONObject status = new JSONObject();
        JSONArray projects = state.optJSONArray("projects");
        if (projects != null) {
            for (int i = 0; i < projects.length(); i++) {
                JSONObject p = projects.getJSONObject(i);
                status.put(p.optString("slug"), p.optString("status"));
            }
        }
        snap.put("status", status);

        JSONObject msgs = new JSONObject();
        JSONArray messages = state.optJSONArray("messages");
        if (messages != null) {
            for (int i = 0; i < messages.length(); i++) {
                JSONObject m = messages.getJSONObject(i);
                JSONObject info = new JSONObject();
                info.put("s", m.optString("status"));
                JSONArray replies = m.optJSONArray("replies");
                info.put("r", replies != null ? replies.length() : 0);
                msgs.put(m.optString("id"), info);
            }
        }
        snap.put("msgs", msgs);

        JSONArray stale = new JSONArray();
        JSONArray sessions = state.optJSONArray("sessions");
        if (sessions != null) {
            for (int i = 0; i < sessions.length(); i++) {
                JSONObject s = sessions.getJSONObject(i);
                if (isHealthStale(s)) stale.put(s.optString("id"));
            }
        }
        snap.put("stale", stale);
        return snap;
    }

    private static JSONArray idsOf(JSONArray arr) throws Exception {
        JSONArray out = new JSONArray();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) out.put(arr.getJSONObject(i).optString("id"));
        }
        return out;
    }

    private static boolean isHealthStale(JSONObject s) {
        String status = s.optString("status");
        return s.optBoolean("isStale", false) && ("working".equals(status) || "waiting".equals(status));
    }

    private static String rateKey(JSONObject r) {
        return r.optString("agent") + "|" + r.optString("projectName") + "|" + r.optString("resetAt");
    }

    private void notifyDiff(JSONObject state, JSONObject prev, JSONObject cur) throws Exception {
        // ----- approvals / questions -----
        Set<String> prevDecisions = stringSet(prev.optJSONArray("decisions"));
        Map<String, JSONObject> decisionMap = new HashMap<>();
        JSONArray decisions = state.optJSONArray("pendingDecisions");
        if (decisions != null) {
            for (int i = 0; i < decisions.length(); i++) {
                JSONObject d = decisions.getJSONObject(i);
                String id = d.optString("id");
                decisionMap.put(id, d);
                if (prevDecisions.contains(id)) continue;
                JSONObject project = d.optJSONObject("project");
                String prefix = project != null ? project.optString("name") + ": " : "";
                alertDecision(id, d, prefix + d.optString("prompt"));
            }
        }

        // ----- rate limits -----
        Set<String> prevRates = stringSet(prev.optJSONArray("rates"));
        JSONArray rl = state.optJSONArray("rateLimited");
        if (rl != null) {
            for (int i = 0; i < rl.length(); i++) {
                JSONObject r = rl.getJSONObject(i);
                String key = rateKey(r);
                if (prevRates.contains(key)) continue;
                String body = r.optString("agent") + (r.optString("projectName").isEmpty() ? "" : " - " + r.optString("projectName"))
                        + ": " + (r.optString("message").isEmpty() ? "quota reached. Progress resumes automatically." : r.optString("message"));
                alert("rate:" + key, "Agent paused by rate limit", body, null);
            }
        }

        // ----- project completion -----
        JSONObject prevStatus = prev.optJSONObject("status");
        JSONArray projects = state.optJSONArray("projects");
        if (projects != null) {
            for (int i = 0; i < projects.length(); i++) {
                JSONObject p = projects.getJSONObject(i);
                String slug = p.optString("slug");
                String was = prevStatus != null ? prevStatus.optString(slug, "") : "";
                if ("complete".equals(p.optString("status")) && !was.isEmpty() && !"complete".equals(was)) {
                    alert("complete:" + slug, p.optString("name") + " is 100% complete",
                            "Every task is claimed done. Open Command Center to verify the evidence.", null);
                }
            }
        }

        // ----- prompt replies and acknowledgements -----
        JSONObject prevMsgs = prev.optJSONObject("msgs");
        JSONArray messages = state.optJSONArray("messages");
        if (messages != null && prevMsgs != null) {
            for (int i = 0; i < messages.length(); i++) {
                JSONObject m = messages.getJSONObject(i);
                String id = m.optString("id");
                JSONObject before = prevMsgs.optJSONObject(id);
                if (before == null) continue; // new prompt sent by the user; nothing to alert
                String projectName = m.isNull("projectName") ? "" : m.optString("projectName");
                String prefix = projectName.isEmpty() ? "" : projectName + " - ";
                int prevReplies = before.optInt("r", 0);
                JSONArray replies = m.optJSONArray("replies");
                int nowReplies = replies != null ? replies.length() : 0;
                if (nowReplies > prevReplies && replies != null) {
                    JSONObject latest = replies.getJSONObject(nowReplies - 1);
                    alert("reply:" + id + ":" + nowReplies, "Agent replied", prefix + latest.optString("body"), null);
                }
                String was = before.optString("s");
                if (!"done".equals(was) && "done".equals(m.optString("status"))) {
                    String note = m.optString("ackNote");
                    if (note.isEmpty()) note = m.optString("body");
                    alert("ack:" + id, "Agent acknowledged your prompt", prefix + note, null);
                }
            }
        }

        // ----- stalled working agents -----
        Set<String> prevStale = stringSet(prev.optJSONArray("stale"));
        JSONArray sessions = state.optJSONArray("sessions");
        if (sessions != null) {
            for (int i = 0; i < sessions.length(); i++) {
                JSONObject s = sessions.getJSONObject(i);
                if (!isHealthStale(s)) continue;
                String id = s.optString("id");
                if (prevStale.contains(id)) continue;
                String projectName = s.isNull("projectName") ? "" : s.optString("projectName");
                alert("stale:" + id, "Agent stopped checking in",
                        s.optString("agent") + (projectName.isEmpty() ? "" : " - " + projectName)
                                + " has not sent a heartbeat for over 5 minutes. Open Command Center to see what it was doing.", null);
            }
        }
    }

    private void alertDecision(String id, JSONObject d, String body) {
        String tag = "decision:" + id;
        Notification.Builder b = baseAlert(tag, "Agent needs your input", body);
        if ("permission".equals(d.optString("kind"))) {
            b.addAction(action("Approve", id, "approved", 1));
            b.addAction(action("Deny", id, "denied", 2));
        }
        nm.notify(tag, ALERT_ID, b.build());
    }

    private Notification.Action action(String label, String decisionId, String status, int requestOffset) {
        Intent i = new Intent(this, WatchService.class);
        i.setAction(ACTION_RESOLVE);
        i.putExtra(EXTRA_DECISION_ID, decisionId);
        i.putExtra(EXTRA_STATUS, status);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getService(this, (decisionId + ":" + status).hashCode(), i, flags);
        return new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_cc), label, pi).build();
    }

    private void alert(String tag, String title, String body, JSONObject unused) {
        Notification.Builder b = baseAlert(tag, title, body);
        nm.notify(tag, ALERT_ID, b.build());
    }

    private Notification.Builder baseAlert(String tag, String title, String body) {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, tag.hashCode(), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_stat_cc)
                .setColor(0xFFA5B4FF)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setCategory(Notification.CATEGORY_STATUS)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true);
        return b;
    }

    private static Set<String> stringSet(JSONArray arr) {
        Set<String> out = new HashSet<>();
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) out.add(arr.optString(i));
        }
        return out;
    }

    private JSONObject loadSnapshot() {
        String raw = prefs.getString("snapshot", "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    private void saveSnapshot(JSONObject snapshot) {
        prefs.edit().putString("snapshot", snapshot.toString()).apply();
    }

    /* ------------------------------ resolve actions ------------------------------ */

    private void submitResolve(String decisionId, String status) {
        if (resolving) return;
        resolving = true;
        scheduler.execute(() -> {
            HttpURLConnection con = null;
            try {
                String base = baseUrl();
                String token = token();
                con = open(base + "/api/phone/decisions/" + Uri.encode(decisionId) + "/resolve", "POST", token);
                con.setDoOutput(true);
                con.setRequestProperty("content-type", "application/json");
                byte[] payload = ("{\"status\":\"" + status + "\",\"response\":\"\"}").getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = con.getOutputStream()) {
                    os.write(payload);
                }
                int code = con.getResponseCode();
                if (code >= 200 && code < 300) {
                    nm.cancel("decision:" + decisionId, ALERT_ID);
                } else {
                    alert("resolve-error:" + decisionId, "Could not send your answer",
                            "The engine answered HTTP " + code + ". Open Command Center and try again.", null);
                }
            } catch (Exception e) {
                alert("resolve-error:" + decisionId, "Could not send your answer",
                        "Could not reach the engine. Open Command Center and try again.", null);
            } finally {
                if (con != null) con.disconnect();
                resolving = false;
            }
        });
    }

    /* ------------------------------ ongoing notification ------------------------- */

    private void updateWatchCard(JSONObject state) {
        try {
            String ws = state.optString("workspace", "Workspace");
            JSONObject sum = state.optJSONObject("summary");
            int pct = sum != null ? sum.optInt("percent", 0) : 0;
            int pending = sum != null ? sum.optInt("pending", 0) : 0;
            JSONArray sessions = state.optJSONArray("sessions");
            int agents = sessions != null ? sessions.length() : 0;
            String line = pct + "%  -  " + pending + " waiting  -  " + agents + (agents == 1 ? " agent" : " agents");
            updateWatchNotification("Watching " + ws, line);
        } catch (Exception ignored) {
        }
    }

    private void updateWatchNotification(String title, String text) {
        nm.notify(NOTIF_WATCH, buildWatchNotification(title, text));
    }

    private Notification buildWatchNotification(String title, String text) {
        Intent open = new Intent(this, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 100, open, flags);
        Intent stop = new Intent(this, WatchService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 101, stop, flags);
        return new Notification.Builder(this, CHANNEL_WATCH)
                .setSmallIcon(R.drawable.ic_stat_cc)
                .setColor(0xFFA5B4FF)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(pi)
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .setShowWhen(false)
                .setCategory(Notification.CATEGORY_SERVICE)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat_cc), "Stop watching", stopPi).build())
                .build();
    }
}
