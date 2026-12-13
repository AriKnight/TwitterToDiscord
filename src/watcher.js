import { EmbedBuilder, PermissionsBitField } from "discord.js";
import { supabase } from "./supabase.js";
import { fetchLatestTweets } from "./twitter.js";

const seenTweets = new Set();
const watchTimers = new Map();

export async function loadWatches() {
  const { data, error } = await supabase.from("twitter_watches").select("*");
  if (error) throw error;
  return data ?? [];
}

export async function isTweetProcessed(tweetId, watchId) {
  if (seenTweets.has(`${watchId}:${tweetId}`)) return true;
  const { data, error } = await supabase
    .from("processed_tweets")
    .select("tweet_id")
    .eq("tweet_id", tweetId)
    .eq("watch_id", watchId)
    .maybeSingle();
  if (error) {
    console.error("[db] processed_tweets lookup failed:", error.message);
    return true; // fail safe: skip rather than double-post
  }
  return data != null;
}

export async function markTweetProcessed(tweetId, watchId) {
  seenTweets.add(`${watchId}:${tweetId}`);
  const { error } = await supabase
    .from("processed_tweets")
    .insert({ tweet_id: tweetId, watch_id: watchId });
  if (error && error.code !== "23505") {
    console.error("[db] processed_tweets insert failed:", error.message);
  }
}

export function matchesFilters(tweet, watch) {
  if (tweet.isRetweet && !watch.include_retweets) return false;
  const filter = watch.media_filter ?? "image";
  if (filter === "image" && !tweet.hasImage) return false;
  if (filter === "text" && tweet.hasImage) return false;
  return true;
}

function buildEmbed(tweet) {
  const embed = new EmbedBuilder()
    .setColor(0x1d9bf0)
    .setAuthor({
      name: `${tweet.author} on X`,
      url: `https://x.com/${tweet.author}`,
      iconURL: tweet.avatar ?? undefined,
    })
    .setDescription(tweet.text || "(no text)")
    .setURL(tweet.link)
    .setFooter({ text: `Tweet ID ${tweet.id}` })
    .setTimestamp(tweet.publishedAt);
  if (tweet.images.length > 0) embed.setImage(tweet.images[0]);
  if (tweet.images.length > 1) {
    embed.addFields({
      name: "More images",
      value: tweet.images.slice(1, 5).map((u) => `[image](${u})`).join(" · "),
    });
  }
  if (tweet.isRetweet) embed.addFields({ name: "Type", value: "Retweet" });
  return embed;
}

export async function forwardTweet(client, watch, tweet) {
  const channel = await client.channels.fetch(watch.discord_channel_id).catch(() => null);
  if (!channel) {
    console.error(`[discord] channel ${watch.discord_channel_id} not found for @${watch.twitter_username}`);
    return false;
  }
  const perms = channel.permissionsFor?.(client.user)?.has?.(
    PermissionsBitField.Flags.ViewChannel | PermissionsBitField.Flags.SendMessages
  );
  if (perms === false) {
    console.error(`[discord] missing permission to post in #${channel.name}`);
    return false;
  }
  const content = watch.role_id
    ? `<@&${watch.role_id}> new post from @${watch.twitter_username}`
    : undefined;
  await channel.send({
    content,
    embeds: [buildEmbed(tweet)],
    allowedMentions: watch.role_id ? { roles: [watch.role_id] } : undefined,
  });
  return true;
}

async function checkWatch(client, watch) {
  try {
    const { tweets } = await fetchLatestTweets(watch.twitter_username);
    for (const tweet of tweets) {
      if (await isTweetProcessed(tweet.id, watch.id)) continue;
      if (!matchesFilters(tweet, watch)) {
        // not wanted by this watch's filters — mark seen so we don't re-check it
        await markTweetProcessed(tweet.id, watch.id);
        continue;
      }
      const sent = await forwardTweet(client, watch, tweet);
      if (sent) await markTweetProcessed(tweet.id, watch.id);
      break; // forward the single newest unprocessed matching post per poll
    }
  } catch (err) {
    console.error(`[watch] @${watch.twitter_username}: ${err.message}`);
  }
}

export async function startPolling(client) {
  const watches = await loadWatches();
  for (const watch of watches) {
    if (watchTimers.has(watch.id)) continue;
    // stagger the timers so multiple accounts don't all poll on the same tick
    const delay = 5000 * (watchTimers.size + 1);
    const timer = setInterval(() => checkWatch(client, watch), 60_000);
    setTimeout(() => checkWatch(client, watch), delay);
    watchTimers.set(watch.id, timer);
  }
  console.log(`[watch] polling ${watchTimers.size} account(s) every 60 seconds`);
}

export function stopPolling(watchId) {
  const timer = watchTimers.get(watchId);
  if (timer) {
    clearInterval(timer);
    watchTimers.delete(watchId);
  }
}
