package dev.agenticpros.commandcenter;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Command Center for Android: pairs with the user's own local engine (engine URL + 6-char code),
 * then shows the same phone companion page in a WebView while a foreground service watches the
 * engine and posts native notifications (with Approve/Deny actions for permission requests).
 */
public class MainActivity extends Activity {

    public static final String ACTION_REPAIR = "dev.agenticpros.commandcenter.action.REPAIR";
    private static final int REQ_NOTIF = 41;
    private static final String APP_VERSION = "0.9.0";

    private SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private WebView webView;
    private ScrollView pairScroll;
    private EditText engineUrl;
    private EditText pairCode;
    private TextView pairError;
    private Button pairBtn;
    private Button pasteBtn;
    private ProgressBar pairProgress;

    private boolean notifAsked = false;
    private boolean webViewOffline = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(WatchService.PREFS, MODE_PRIVATE);
        setContentView(R.layout.activity_main);
        applySystemBarInsets();
        bindViews();
        setupWebView();

        Intent intent = getIntent();
        if (intent != null && ACTION_REPAIR.equals(intent.getAction())) {
            handleRepair();
            return;
        }
        if (intent != null && handleDeepLink(intent)) return;

        if (isPaired()) {
            showWebView();
        } else {
            showPairView();
        }
    }

    /** Edge-to-edge on Android 11+: keep content clear of status bar, nav bar, cutout and keyboard. */
    private void applySystemBarInsets() {
        if (Build.VERSION.SDK_INT < 30) return;
        getWindow().setDecorFitsSystemWindows(false);
        View root = findViewById(R.id.root);
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            android.graphics.Insets bars = insets.getInsets(
                    android.view.WindowInsets.Type.systemBars()
                            | android.view.WindowInsets.Type.displayCutout()
                            | android.view.WindowInsets.Type.ime());
            v.setPadding(0, bars.top, 0, bars.bottom);
            return insets;
        });
        root.requestApplyInsets();
    }

    private void bindViews() {
        webView = findViewById(R.id.webView);
        pairScroll = findViewById(R.id.pairScroll);
        engineUrl = findViewById(R.id.engineUrl);
        pairCode = findViewById(R.id.pairCode);
        pairError = findViewById(R.id.pairError);
        pairBtn = findViewById(R.id.pairBtn);
        pasteBtn = findViewById(R.id.pasteBtn);
        pairProgress = findViewById(R.id.pairProgress);

        pairBtn.setOnClickListener(v -> attemptPairFromInputs());
        pasteBtn.setOnClickListener(v -> pastePairingLink());
        pairCode.setOnEditorActionListener((v, actionId, event) -> {
            attemptPairFromInputs();
            return true;
        });
    }

    /* ---------------------------------- pairing ---------------------------------- */

    private boolean isPaired() {
        return !prefs.getString("phone_token", "").isEmpty() && !prefs.getString("base_url", "").isEmpty();
    }

    private void showPairView() {
        webView.setVisibility(View.GONE);
        pairScroll.setVisibility(View.VISIBLE);
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel("repair", 1);
        } catch (Exception ignored) {
        }
        String savedBase = prefs.getString("base_url", "");
        if (engineUrl.getText().toString().trim().isEmpty() && !savedBase.isEmpty()) engineUrl.setText(savedBase);
    }

    private void showWebView() {
        pairScroll.setVisibility(View.GONE);
        webView.setVisibility(View.VISIBLE);
        loadPhonePage();
        ensureNotificationPermissionAndStart();
    }

    private void loadPhonePage() {
        String base = prefs.getString("base_url", "");
        if (base.isEmpty()) return;
        webViewOffline = false;
        webView.loadUrl(base + "/phone");
    }

    /** Branded dark offline page instead of WebView's default "Webpage not available" screen. */
    private void showOfflinePage(WebView view, String detail) {
        if (webViewOffline) return;
        webViewOffline = true;
        String base = prefs.getString("base_url", "");
        String safeBase = escapeHtml(base);
        String safeDetail = escapeHtml(detail == null ? "" : detail);
        String html = "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>"
                + "html,body{margin:0;background:#0B0D10;color:#EEF1F5;font-family:-apple-system,Roboto,sans-serif}"
                + ".wrap{padding:56px 26px 32px}"
                + ".mark{width:54px;height:54px;border-radius:16px;background:linear-gradient(135deg,#A5B4FF,#63D29B);display:flex;align-items:center;justify-content:center;color:#0B0D10;font-weight:800;font-size:20px;margin-bottom:26px}"
                + "h1{font-size:24px;margin:0 0 10px}p{color:#9AA3B5;font-size:14px;line-height:1.6;margin:0 0 14px}"
                + ".sub b{color:#C9D2E0;font-weight:600}.detail{font-family:monospace;font-size:11.5px;color:#6F7783;margin-bottom:22px}"
                + "button{width:100%;height:50px;border:0;border-radius:12px;background:#A5B4FF;color:#0B0D10;font-size:15px;font-weight:700}"
                + ".note{color:#6F7783;font-size:12px;margin-top:24px}"
                + "</style></head><body><div class='wrap'><div class='mark'>CC</div>"
                + "<h1>Can't reach your engine</h1>"
                + "<p class='sub'>Trying <b>" + safeBase + "</b>. Check that your computer is awake and the Command Center engine is running, and that this phone is on the same Wi-Fi or Tailscale.</p>"
                + (safeDetail.isEmpty() ? "" : "<p class='detail'>" + safeDetail + "</p>")
                + "<button onclick=\"location.href='" + safeBase + "/phone'\">Retry now</button>"
                + "<p class='note'>Background watching keeps retrying every few seconds. If the engine restarted, you may need to pair again from the dashboard.</p>"
                + "</div></body></html>";
        view.loadDataWithBaseURL(base, html, "text/html", "utf-8", null);
    }

    private static String escapeHtml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }

    private void handleRepair() {
        stopWatchService();
        prefs.edit().remove("phone_token").putString("snapshot", "").apply();
        clearWebStorage();
        webView.loadUrl("about:blank");
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel("repair", 1);
        showPairView();
    }

    private void clearWebStorage() {
        try {
            WebStorage.getInstance().deleteAllData();
            webView.clearCache(true);
            webView.clearHistory();
        } catch (Exception ignored) {
        }
    }

    private void showPairError(String message) {
        pairError.setText(message);
        pairError.setVisibility(View.VISIBLE);
    }

    private void setPairBusy(boolean busy) {
        pairProgress.setVisibility(busy ? View.VISIBLE : View.GONE);
        pairBtn.setEnabled(!busy);
        pasteBtn.setEnabled(!busy);
    }

    private void attemptPairFromInputs() {
        String rawUrl = engineUrl.getText().toString().trim();
        String rawCode = pairCode.getText().toString().trim();
        if (rawUrl.isEmpty()) {
            showPairError("Enter the engine URL from the dashboard (for example http://192.168.0.6:8787).");
            return;
        }
        String base;
        String code = rawCode;
        if (rawUrl.contains("/phone")) {
            String[] parsed = parseLink(rawUrl);
            base = parsed[0];
            if (code.isEmpty()) code = parsed[1];
        } else {
            base = normalizeBase(rawUrl);
        }
        code = code.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        if (base.isEmpty()) {
            showPairError("That engine URL does not look right. Use the http:// address shown in Pair phone.");
            return;
        }
        if (code.length() < 4) {
            showPairError("Enter the 6-character pairing code shown in the dashboard.");
            return;
        }
        pairError.setVisibility(View.GONE);
        setPairBusy(true);
        final String fBase = base;
        final String fCode = code;
        io.execute(() -> {
            HttpURLConnection con = null;
            try {
                con = (HttpURLConnection) new URL(fBase + "/api/phone/claim").openConnection();
                con.setRequestMethod("POST");
                con.setConnectTimeout(6000);
                con.setReadTimeout(6000);
                con.setDoOutput(true);
                con.setRequestProperty("content-type", "application/json");
                con.setRequestProperty("accept", "application/json");
                byte[] payload = ("{\"code\":\"" + fCode + "\",\"name\":\"Android app\"}").getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = con.getOutputStream()) {
                    os.write(payload);
                }
                int status = con.getResponseCode();
                String body = readStream(status >= 400 ? con.getErrorStream() : con.getInputStream());
                if (status == 200) {
                    JSONObject json = new JSONObject(body);
                    String token = json.optString("token", "");
                    if (token.isEmpty()) throw new IllegalStateException("No token in response");
                    main.post(() -> onPaired(fBase, token));
                } else {
                    String msg = "Pairing failed (HTTP " + status + ").";
                    try {
                        JSONObject json = new JSONObject(body);
                        String err = json.optString("error", "");
                        if (!err.isEmpty()) msg = err;
                    } catch (Exception ignored) {
                    }
                    if (status == 404) msg = "That code is invalid or expired. Create a fresh code in the dashboard (Pair phone).";
                    final String fMsg = msg;
                    main.post(() -> {
                        setPairBusy(false);
                        showPairError(fMsg);
                    });
                }
            } catch (Exception e) {
                main.post(() -> {
                    setPairBusy(false);
                    showPairError("Could not reach " + fBase + ". Check the engine is running and the phone is on the same Wi-Fi or Tailscale.\n(" + e.getClass().getSimpleName() + ")");
                });
            } finally {
                if (con != null) con.disconnect();
            }
        });
    }

    private void onPaired(String base, String token) {
        prefs.edit()
                .putString("base_url", base)
                .putString("phone_token", token)
                .putString("snapshot", "")
                .putBoolean("watching", true)
                .apply();
        setPairBusy(false);
        pairCode.setText("");
        pairError.setVisibility(View.GONE);
        showWebView();
    }

    private void pastePairingLink() {
        try {
            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip() || cm.getPrimaryClip() == null || cm.getPrimaryClip().getItemCount() == 0) {
                showPairError("Clipboard is empty. Copy the pairing link or type the engine URL and code.");
                return;
            }
            CharSequence clip = cm.getPrimaryClip().getItemAt(0).coerceToText(this);
            String text = clip == null ? "" : clip.toString().trim();
            if (text.isEmpty()) {
                showPairError("Clipboard is empty.");
                return;
            }
            if (text.startsWith("commandcenter://")) {
                Uri uri = Uri.parse(text);
                String base = uri.getQueryParameter("base");
                String code = uri.getQueryParameter("code");
                if (base != null) engineUrl.setText(normalizeBase(base));
                if (code != null) pairCode.setText(code.toUpperCase(Locale.ROOT));
                if (base != null && code != null) attemptPairFromInputs();
                return;
            }
            String[] parsed = parseLink(text);
            if (!parsed[0].isEmpty()) engineUrl.setText(parsed[0]);
            if (!parsed[1].isEmpty()) {
                pairCode.setText(parsed[1]);
                attemptPairFromInputs();
            } else {
                showPairError("No pairing code found in that text. Set a fresh code in the dashboard and copy its link, or enter the URL and code above.");
            }
        } catch (Exception e) {
            showPairError("Could not read the clipboard. Paste the link into the Engine URL field instead.");
        }
    }

    /** commandcenter://pair?base=...&code=... or http(s)://host:port/phone?code=... */
    private boolean handleDeepLink(Intent intent) {
        if (!Intent.ACTION_VIEW.equals(intent.getAction())) return false;
        Uri data = intent.getData();
        if (data == null) return false;
        String scheme = data.getScheme() == null ? "" : data.getScheme().toLowerCase(Locale.ROOT);
        String base = "";
        String code = "";
        if ("commandcenter".equals(scheme)) {
            String qBase = data.getQueryParameter("base");
            String qUrl = data.getQueryParameter("url");
            String qCode = data.getQueryParameter("code");
            if (qBase != null && !qBase.isEmpty()) base = normalizeBase(qBase);
            if (qUrl != null && !qUrl.isEmpty()) {
                String[] parsed = parseLink(qUrl);
                if (base.isEmpty()) base = parsed[0];
                if (qCode == null || qCode.isEmpty()) code = parsed[1];
            }
            if (qCode != null) code = qCode;
        } else if ("http".equals(scheme) || "https".equals(scheme)) {
            String[] parsed = parseLink(data.toString());
            base = parsed[0];
            code = parsed[1];
        } else {
            return false;
        }
        code = code == null ? "" : code.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
        if (base.isEmpty() && code.isEmpty()) return false;
        if (!base.isEmpty()) engineUrl.setText(base);
        if (!code.isEmpty()) pairCode.setText(code);
        if (!base.isEmpty() && !code.isEmpty()) {
            // A deep link with a code is an explicit pairing attempt: leave any old pairing first.
            stopWatchService();
            showPairView();
            attemptPairFromInputs();
            return true;
        }
        showPairView();
        if (!base.isEmpty()) showPairError("Scan or copy a fresh pairing link, or enter the 6-character code from Pair phone.");
        return true;
    }

    private static String normalizeBase(String raw) {
        if (raw == null) return "";
        String value = raw.trim();
        if (value.isEmpty()) return "";
        if (!value.contains("://")) value = "http://" + value;
        try {
            Uri u = Uri.parse(value);
            String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
            if (!"http".equals(scheme) && !"https".equals(scheme)) return "";
            String authority = u.getEncodedAuthority();
            if (authority == null || authority.isEmpty()) return "";
            return scheme + "://" + authority;
        } catch (Exception e) {
            return "";
        }
    }

    /** Returns [base, code] parsed from a phone page URL or plain engine URL. */
    private static String[] parseLink(String raw) {
        if (raw == null) return new String[]{"", ""};
        String value = raw.trim();
        if (value.isEmpty()) return new String[]{"", ""};
        if (!value.contains("://")) value = "http://" + value;
        try {
            Uri u = Uri.parse(value);
            String base = normalizeBase(value);
            String code = u.getQueryParameter("code");
            code = code == null ? "" : code.toUpperCase(Locale.ROOT).replaceAll("[^A-Z0-9]", "");
            return new String[]{base, code};
        } catch (Exception e) {
            return new String[]{"", ""};
        }
    }

    /* ------------------------------ webview + bridge ----------------------------- */

    private void setupWebView() {
        webView.setBackgroundColor(Color.parseColor("#0B0D10"));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(true);
        s.setUserAgentString(s.getUserAgentString() + " CommandCenterAndroid/" + APP_VERSION);

        webView.addJavascriptInterface(new NativeBridge(), "CCNative");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String target = uri.toString();
                String base = prefs.getString("base_url", "");
                if (!base.isEmpty() && (target.equals(base) || target.startsWith(base + "/"))) return false;
                String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String detail = error != null && error.getDescription() != null ? error.getDescription().toString() : "";
                    showOfflinePage(view, detail);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url == null) return;
                String base = prefs.getString("base_url", "");
                if (base.isEmpty() || !(url.equals(base) || url.startsWith(base + "/"))) return;
                if (url.equals(base + "/phone") || url.startsWith(base + "/phone?")) webViewOffline = false;
                // The page reads the phone token from CCNative.getPhoneToken() on boot, so no
                // localStorage seeding or reload is needed. Refresh the native bar state.
                view.evaluateJavascript("window.__ccNativeApp=true;if(window.ccNativeRefresh)window.ccNativeRefresh();", null);
            }
        });
    }

    private void refreshNativeUi() {
        if (webView == null) return;
        webView.evaluateJavascript("window.__ccNativeApp=true;if(window.ccNativeRefresh)window.ccNativeRefresh();", null);
    }

    private class NativeBridge {
        @JavascriptInterface
        public boolean isWatching() {
            return prefs.getBoolean("watching", true) && !prefs.getString("phone_token", "").isEmpty();
        }

        @JavascriptInterface
        public boolean serviceRunning() {
            return WatchService.running;
        }

        @JavascriptInterface
        public boolean hasNotificationPermission() {
            return hasNotifPermission();
        }

        @JavascriptInterface
        public boolean isPaired() {
            return MainActivity.this.isPaired();
        }

        @JavascriptInterface
        public String appVersion() {
            return APP_VERSION;
        }

        @JavascriptInterface
        public String engineBase() {
            return prefs.getString("base_url", "");
        }

        /** The phone page uses this instead of localStorage when running inside the Android app. */
        @JavascriptInterface
        public String getPhoneToken() {
            return prefs.getString("phone_token", "");
        }

        @JavascriptInterface
        public void setWatching(final boolean on) {
            prefs.edit().putBoolean("watching", on).apply();
            runOnUiThread(() -> {
                if (on) {
                    ensureNotificationPermissionAndStart();
                } else {
                    stopWatchService();
                }
                main.postDelayed(MainActivity.this::refreshNativeUi, 250);
            });
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                notifAsked = true;
                if (Build.VERSION.SDK_INT >= 33) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
                } else {
                    ensureNotificationPermissionAndStart();
                }
            });
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    startActivity(i);
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void unpair() {
            runOnUiThread(() -> {
                stopWatchService();
                prefs.edit().remove("phone_token").putString("snapshot", "").apply();
                clearWebStorage();
                webView.loadUrl("about:blank");
                showPairView();
            });
        }
    }

    /* ------------------------------ permissions + service ------------------------ */

    private boolean hasNotifPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private void ensureNotificationPermissionAndStart() {
        if (prefs.getString("phone_token", "").isEmpty()) return;
        if (hasNotifPermission()) {
            if (prefs.getBoolean("watching", true)) startWatchService();
        } else if (!notifAsked) {
            notifAsked = true;
            if (Build.VERSION.SDK_INT >= 33) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
            }
        }
        main.postDelayed(this::refreshNativeUi, 300);
    }

    private void startWatchService() {
        if (prefs.getString("phone_token", "").isEmpty() || !prefs.getBoolean("watching", true)) return;
        try {
            Intent i = new Intent(this, WatchService.class).setAction(WatchService.ACTION_START);
            startForegroundService(i);
        } catch (Exception e) {
            Toast.makeText(this, "Could not start background watching: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void stopWatchService() {
        try {
            if (WatchService.running) {
                startService(new Intent(this, WatchService.class).setAction(WatchService.ACTION_STOP));
            } else {
                stopService(new Intent(this, WatchService.class));
            }
        } catch (Exception e) {
            stopService(new Intent(this, WatchService.class));
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIF) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                ensureNotificationPermissionAndStart();
                if (webViewOffline) loadPhonePage();
            } else {
                Toast.makeText(this, "Notifications are off. You can still use the app; enable notifications from the in-app Android bar.", Toast.LENGTH_LONG).show();
            }
            main.postDelayed(this::refreshNativeUi, 400);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (isPaired()) {
            if (webViewOffline && webView.getVisibility() == View.VISIBLE) loadPhonePage();
            if (prefs.getBoolean("watching", true) && hasNotifPermission() && !WatchService.running) startWatchService();
            main.postDelayed(this::refreshNativeUi, 400);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent == null) return;
        if (ACTION_REPAIR.equals(intent.getAction())) {
            handleRepair();
        } else if (intent.getData() != null) {
            handleDeepLink(intent);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.getVisibility() == View.VISIBLE && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        super.onDestroy();
    }

    private static String readStream(InputStream in) throws Exception {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            char[] buf = new char[4096];
            int n;
            while ((n = r.read(buf)) > 0) sb.append(buf, 0, n);
        }
        return sb.toString();
    }
}
