import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { loadConfig } from "./lib/config.js";
import { loadState, saveState } from "./lib/state.js";
import { apiCall, getChannelTitle } from "./lib/telegram.js";
import { buildTags } from "./lib/tagger.js";
import {
  extractText,
  getLinks,
  getTitle,
  renderMarkdown,
} from "./lib/renderer.js";
import { ensureDir, log, slugify } from "./lib/utils.js";
import { hostMessageMedia } from "./lib/mediaStorage.js";
import { deployPostsJsonIfNeeded } from "./lib/websiteSync.js";

const ROOT = process.cwd();

/**
 * Construct the destination file path for a message.
 */
function buildFilePath(vaultPath, message, title) {
  const date = new Date(message.date * 1000);
  const year = String(date.getUTCFullYear());
  const fileName = `${year}-${String(date.getUTCMonth() + 1).padStart(
    2,
    "0"
  )}-${String(date.getUTCDate()).padStart(2, "0")}_${String(
    date.getUTCHours()
  ).padStart(2, "0")}-${String(date.getUTCMinutes()).padStart(
    2,
    "0"
  )}-${String(date.getUTCSeconds()).padStart(2, "0")}_${slugify(
    title
  )}_id-${message.message_id}.md`;
  return path.join(vaultPath, year, fileName);
}

/**
 * Write a single Telegram message to the Obsidian vault.
 */
async function writeMessageToVault(config, state, channelTitle, message) {
  const text = extractText(message);
  const title = getTitle(text, message.message_id);
  const links = getLinks(text);
  const tags = buildTags(text, links, config.baseTags);

  const mapped = state.messages[String(message.message_id)];
  const filePath = mapped?.filePath
    ? path.resolve(ROOT, mapped.filePath)
    : buildFilePath(config.vaultPath, message, title);

  const hostedMedia = await hostMessageMedia(config, state, message);
  const markdown = renderMarkdown({ channelTitle, message, tags, hostedMedia });
  await ensureDir(filePath);
  await fs.writeFile(filePath, markdown, "utf8");

  state.messages[String(message.message_id)] = {
    filePath: path.relative(ROOT, filePath),
    updatedAt: new Date().toISOString(),
    edited: Boolean(message.edit_date),
    mediaUrls: hostedMedia.filter((item) => item.publicUrl).map((item) => item.publicUrl),
  };

  try {
    const { exportVaultToWebsite } = await import("./lib/exporter.js");
    await exportVaultToWebsite(config);
    deployPostsJsonIfNeeded(config);
  } catch (err) {
    log(`Failed to run export after writing post: ${err.message}`);
  }
}

/**
 * Handle a single update from Telegram.
 */
async function processUpdate(config, state, channelTitle, update) {
  const message = update.channel_post || update.edited_channel_post || null;
  if (!message) return;
  if (String(message.chat.id) !== String(config.channelChatId)) return;

  await writeMessageToVault(config, state, channelTitle, message);
  const status = update.edited_channel_post ? "updated" : "created";
  log(`${status} post ${message.message_id}`);
}

/**
 * Run daily export and push to website.
 */
async function runDailyDeploy(config) {
  try {
    log("[DailyDeploy] 🚀 Running scheduled daily deploy to website...");
    const { prepareWebsiteRepo, deployWebsiteBatch } = await import("./lib/siteDeploy.js");
    prepareWebsiteRepo(config);

    const { exportVaultToWebsite } = await import("./lib/exporter.js");
    await exportVaultToWebsite(config);

    // Auto-translate top posts to English if translate script exists in website repo
    const translateScript = path.join(config.websitePath, "scripts", "translate_posts.py");
    const { existsSync } = await import("node:fs");
    if (existsSync(translateScript)) {
      log("[DailyDeploy] 🌐 Auto-translating recent posts for bilingual portfolio...");
      try {
        const { execSync } = await import("node:child_process");
        execSync(`python "${translateScript}" --count 50`, {
          cwd: config.websitePath,
          stdio: "inherit"
        });
      } catch (e) {
        log(`[DailyDeploy] ⚠️ Translation step warning: ${e.message}`);
      }
    }

    const result = deployWebsiteBatch(config);
    if (result.pushed) {
      log("[DailyDeploy] ✅ Daily batch pushed to GitHub; Vercel redeploy started!");
    } else {
      log("[DailyDeploy] ℹ️ Site is already up to date, nothing to push.");
    }
  } catch (err) {
    log(`[DailyDeploy] ❌ Error during daily deploy: ${err.message}`);
  }
}

/**
 * Schedule daily deploy at target time every 24 hours.
 */
function scheduleDailyDeploy(config) {
  const targetHour = config.dailyDeployHour !== undefined ? config.dailyDeployHour : 3;
  const targetMinute = config.dailyDeployMinute !== undefined ? config.dailyDeployMinute : 0;

  function setTimer() {
    const now = new Date();
    const next = new Date(now);
    next.setHours(targetHour, targetMinute, 0, 0);
    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }
    const msUntil = next.getTime() - now.getTime();
    const hours = Math.floor(msUntil / (1000 * 60 * 60));
    const mins = Math.floor((msUntil % (1000 * 60 * 60)) / (1000 * 60));
    log(`[DailyDeploy] ⏰ Next daily deploy scheduled for ${next.toLocaleDateString()} at ${String(targetHour).padStart(2, '0')}:${String(targetMinute).padStart(2, '0')} (in ${hours}h ${mins}m)`);

    setTimeout(async () => {
      await runDailyDeploy(config);
      setTimer();
    }, msUntil);
  }

  setTimer();
}

/**
 * Main application loop.
 */
async function main() {
  const config = await loadConfig();
  const state = await loadState();
  const channelTitle = await getChannelTitle(
    config.botToken,
    config.channelChatId
  );

  await fs.mkdir(config.vaultPath, { recursive: true });
  log(`Vault path: ${config.vaultPath}`);
  log(`Listening for Telegram posts from ${config.channelChatId}`);

  if (config.dailyDeploy !== false && config.websitePath) {
    scheduleDailyDeploy(config);
  } else if (!config.websiteAutoDeploy) {
    log("Website auto-deploy is OFF. Run deploy_posts.bat when ready to publish.");
  }

  try {
    const { exportVaultToWebsite } = await import("./lib/exporter.js");
    await exportVaultToWebsite(config);
  } catch (err) {
    log(`Failed to run startup export: ${err.message}`);
  }

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const updates = await apiCall(config.botToken, "getUpdates", {
        offset: state.lastUpdateId + 1,
        timeout: config.pollTimeoutSec,
        allowed_updates: JSON.stringify(["channel_post", "edited_channel_post"]),
      });

      for (const update of updates) {
        await processUpdate(config, state, channelTitle, update);
        state.lastUpdateId = Math.max(state.lastUpdateId, update.update_id);
      }

      if (updates.length) {
        await saveState(state);
      }
    } catch (error) {
      log(`Error: ${error.message}`);
      await saveState(state);
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(config.pollIntervalMs, 3000))
      );
    }

    await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
