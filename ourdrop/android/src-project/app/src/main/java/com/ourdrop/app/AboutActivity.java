package com.ourdrop.app;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;

public class AboutActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_about);
        // v65: website option in About (other apps/projects removed).
        View website = findViewById(R.id.websiteBtn);
        if (website != null) {
            website.setOnClickListener(v -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW,
                            Uri.parse("https://aliemamrabbi-ourdrop.static.hf.space/")));
                } catch (Exception ignored) {
                }
            });
        }
    }
}
