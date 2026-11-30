import { loadConfig } from "../lib/config.js";
import { exportVaultToWebsite } from "../lib/exporter.js";
import { deployWebsiteBatch, prepareWebsiteRepo } from "../lib/siteDeploy.js";
import { execSync } from "child_process";
import path from "path";
import fs from "fs";

async function main() {
  try {
    const config = await loadConfig();

    if (!config.websitePath) {
      console.error("Error: websitePath is not configured in config.json!");
      process.exit(1);
    }

    // Auto-sync latest posts from TV Box before deployment
    if (process.platform === 'win32') {
      const candidatePaths = [
        path.join('D:', '_CODE_2026_', 'H96_TV_Box_Project', 'sync_posts_from_box.py'),
        path.join('C:', 'Users', 'alevo', 'Desktop', 'H96_TV_Box_Project', 'sync_posts_from_box.py')
      ];
      const syncScript = candidatePaths.find(p => fs.existsSync(p));
      if (syncScript) {
        console.log("\n🔄 Step 1/3: Checking & syncing latest posts from TV Box...");
        try {
          execSync(`python "${syncScript}"`, { stdio: 'inherit' });
        } catch (e) {
          console.warn("⚠️ TV Box sync skipped or offline, proceeding with local vault.");
        }
      }
    }

    // Ensure repository is clean, on branch main, and up to date before exporting
    prepareWebsiteRepo(config);

    console.log("\n📦 Step 2/3: Exporting Obsidian vault to posts.json...");
    await exportVaultToWebsite(config);

    // Auto-translate top posts to English if translate script exists in website repo
    const translateScript = path.join(config.websitePath, "scripts", "translate_posts.py");
    if (fs.existsSync(translateScript)) {
      console.log("\n🌐 Auto-translating recent posts for bilingual portfolio...");
      try {
        execSync(`python "${translateScript}" --count 50`, {
          cwd: config.websitePath,
          stdio: "inherit"
        });
      } catch (e) {
        console.warn("⚠️ Translation step warning:", e.message);
      }
    }

    // Generate lively English TTS audio versions for new audio posts (Gemini TTS)
    const enAudioScript = path.join(config.websitePath, "scripts", "generate_en_audio.py");
    if (fs.existsSync(enAudioScript)) {
      console.log("\n🎙️ Generating English audio versions via Gemini TTS...");
      try {
        execSync(`python "${enAudioScript}"`, {
          cwd: config.websitePath,
          stdio: "inherit"
        });
      } catch (e) {
        console.warn("⚠️ English audio generation warning:", e.message);
      }
    }

    // Sync Telegram media (images, video, audio) to Cloudflare R2 if script exists
    const r2SyncScript = path.join(config.websitePath, "scripts", "sync_media_r2.py");
    if (fs.existsSync(r2SyncScript)) {
      console.log("\n☁️ Syncing Telegram media to Cloudflare R2...");
      try {
        execSync(`python "${r2SyncScript}"`, {
          cwd: config.websitePath,
          stdio: "inherit"
        });
      } catch (e) {
        console.warn("⚠️ R2 media sync warning:", e.message);
      }
    }

    console.log("🚀 Step 3/3: Deploying posts.json and media to the live website...");
    const result = deployWebsiteBatch(config);

    if (!result.pushed) {
      console.log("\nℹ️ Nothing new to deploy. Site is already up to date.\n");
      return;
    }

    console.log("\n✅ Success! Posts and media pushed. Vercel is redeploying now.\n");
  } catch (err) {
    console.error(`\n❌ Deployment failed: ${err.message}\n`);
    process.exit(1);
  }
}

main();
