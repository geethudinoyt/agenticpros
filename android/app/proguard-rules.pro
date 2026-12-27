# Keep the JavaScript bridge methods reachable from WebView.
-keepclassmembers class dev.agenticpros.commandcenter.MainActivity$NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
