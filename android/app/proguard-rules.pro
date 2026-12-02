# Keep Capacitor classes & custom native plugins
-keep class com.getcapacitor.** { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
}
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class com.dailyflow.app.** { *; }

# Keep Jetpack Security / Tink & Biometric
-keep class androidx.security.crypto.** { *; }
-keep class androidx.biometric.** { *; }
-keep class com.google.crypto.tink.** { *; }

# Suppress R8 missing-class warnings for optional Tink / Conscrypt / Legacy HTTP classes
-dontwarn com.google.errorprone.annotations.**
-dontwarn com.google.crypto.tink.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**
-dontwarn org.joda.time.**
-dontwarn org.apache.http.**
-dontwarn android.net.http.**
-dontwarn java.lang.invoke.**

# Strip verbose debug logs in Release builds
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(java.lang.String, int);
    public static int v(...);
    public static int d(...);
}
