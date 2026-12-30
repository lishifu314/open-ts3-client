package com.opents3.client;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.Locale;

/** What Android and the maker of the phone allow us in the background, the way to their pages, and installing an update. */
final class PhoneSettings {
    private static final String TAG = "OTS3";
    /** Where makers keep "may start by itself". Tried one after the other. */
    private static final String[][] AUTOSTART = {
        {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
        {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
        {"com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"},
        {"com.oplus.safecenter", "com.oplus.safecenter.permission.startup.StartupAppListActivity"},
        {"com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"},
        {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
        {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"},
        {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
        {"com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"},
        {"com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
    };

    private final Activity activity;
    private final int askCode;
    private boolean asked; // Android shows its question twice at most, then never again

    PhoneSettings(Activity activity, int askCode) {
        this.activity = activity;
        this.askCode = askCode;
    }

    /** Called on a WebView thread. */
    String state() {
        try {
            PowerManager power = activity.getSystemService(PowerManager.class);
            return new JSONObject()
                    .put("sdk", Build.VERSION.SDK_INT)
                    .put("maker", String.valueOf(Build.MANUFACTURER).toLowerCase(Locale.ROOT))
                    .put("notices", activity.getSystemService(NotificationManager.class).areNotificationsEnabled())
                    .put("banners", Notices.banners(activity))
                    .put("battery", power.isIgnoringBatteryOptimizations(activity.getPackageName()))
                    .put("service", VoiceService.isRunning())
                    .put("told", Notices.get(activity).report())
                    .put("away", Background.before())
                    .put("model", Build.MODEL)
                    .put("microphone", activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
                    .toString();
        } catch (JSONException e) {
            return "{}";
        }
    }

    @SuppressLint("BatteryLife")
    void open(String what) {
        Uri us = Uri.fromParts("package", activity.getPackageName(), null);
        switch (what) {
            case "notices":
                if (Build.VERSION.SDK_INT >= 33 && !asked && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                        && activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                    asked = true;
                    activity.requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, askCode);
                    return;
                }
                if (go(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.getPackageName()))) return;
                break;
            case "battery":
                if (go(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, us))) return;
                if (go(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) return;
                break;
            case "autostart":
                for (String[] page : AUTOSTART) if (go(new Intent().setComponent(new ComponentName(page[0], page[1])))) return;
                break;
            default:
                break;
        }
        go(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, us));
    }

    private boolean go(Intent intent) {
        try {
            activity.startActivity(intent);
            return true;
        } catch (Exception e) { // no such page, or it is not for others
            return false;
        }
    }

    /** `name` is a file that src/gui/updates.mjs has fetched and checked. */
    void install(String name) {
        File file = UpdateFile.find(activity, name);
        if (file == null) {
            Toast.makeText(activity, "安装包不见了，重新下载一次", Toast.LENGTH_LONG).show();
            return;
        }
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(activity, "先允许这个应用安装软件，再回来点一次“安装”", Toast.LENGTH_LONG).show();
            if (go(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.fromParts("package", activity.getPackageName(), null)))) return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(UpdateFile.uri(activity, name), UpdateFile.TYPE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (!go(intent)) {
            Log.w(TAG, "no installer for " + name);
            Toast.makeText(activity, "手机没有打开安装界面，用浏览器下载试试", Toast.LENGTH_LONG).show();
        }
    }
}
