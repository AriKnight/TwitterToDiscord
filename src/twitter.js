import Parser from "rss-parser";
import { Rettiwt, TweetFilter } from "rettiwt-api";
import { recordSession } from "./session.js";

const parser = new Parser({
  headers: { "User-Agent": "Mozilla/5.0 (compatible; TwitterDiscordBot/1.0)" },
});

// Nitter instances are public RSS mirrors of Twitter/X accounts. They go up and
// down frequently, so we try each one in turn as a fallback.
const NITTER_INSTANCES = [
  "https://nitter.net",
  "https://nitter.poast.org",
  "https://lightbrd.com",
  "https://nitter.privacyredirect.com",
];

let authenticatedClient = null;
let authenticatedClientChecked = false;

function getAuthenticatedClient() {
  const token = process.env.TWITTER_AUTH_TOKEN;
  if (!token) return null;
  if (!authenticatedClient && !authenticatedClientChecked) {
    try {
      authenticatedClient = new Rettiwt({ apiKey: token });
      authenticatedClientChecked = true;
      console.log("[twitter] using authenticated session from TWITTER_AUTH_TOKEN");
    } catch (err) {
      console.error(`[twitter] invalid TWITTER_AUTH_TOKEN (${err.message}); falling back to public feeds`);
      authenticatedClientChecked = true;
      authenticatedClient = null;
    }
  }
  return authenticatedClient;
}

export async function verifySession() {
  const client = getAuthenticatedClient();
  if (!client) {
    return { ok: false, message: "No TWITTER_AUTH_TOKEN set in .env — using public mirror feeds only." };
  }
  try {
    const me = await client.user.details();
    await recordSession("user", me.userName ?? me.id);
    return { ok: true, username: me.userName, message: `Signed in as @${me.userName}.` };
  } catch (err) {
    return { ok: false, message: `Your Twitter token was rejected (${err.message}). Generate a fresh one from your browser cookies and update .env — until then public mirror feeds are used, which are slower and less reliable.` };
  }
}

// Normalizes the two possible sources into one tweet shape:
// { id, text, link, author, avatar, images, publishedAt, isRetweet, hasImage }
function fromRettiwtTweet(t) {
  const media = (t.media ?? []).map((m) => ({ type: String(m.type), url: m.url })).filter((m) => m.url);
  return {
    id: t.id,
    text: (t.fullText ?? "").replace(/\s+/g, " ").trim(),
    link: t.url ?? `https://x.com/${t.tweetBy?.userName}/status/${t.id}`,
    author: t.tweetBy?.userName,
    avatar: t.tweetBy?.profileImage ?? null,
    images: media.filter((m) => m.type === "PHOTO").map((m) => m.url),
    publishedAt: t.createdAt ? new Date(t.createdAt) : new Date(),
    isRetweet: t.retweetedTweet != null,
    hasImage: media.some((m) => m.type === "PHOTO"),
  };
}

async function fetchViaAuthenticated(username, count = 20) {
  const client = getAuthenticatedClient();
  const user = await client.user.details(username);
  if (!user?.id) throw new Error(`could not resolve @${username}`);
  const timeline = await client.user.timeline(user.id, count);
  const tweets = (timeline?.list ?? timeline ?? [])
    .map(fromRettiwtTweet)
    .filter((t) => t.author);
  return tweets;
}

function extractMedia(item) {
  const images = [];
  const html = item.content ?? item["content:encoded"] ?? "";
  for (const match of html.matchAll(/<img[^>]+src="([^"]+)"/g)) {
    let url = match[1];
    if (url.startsWith("/")) url = `https://nitter.net${url}`;
    if (url.includes("pic.x.com") || url.includes("/pic/")) images.push(url);
  }
  if (item.enclosure?.url) {
    let url = item.enclosure.url;
    if (url.startsWith("/")) url = `https://nitter.net${url}`;
    images.push(url);
  }
  return [...new Set(images)];
}

async function fetchViaMirror(username) {
  let lastError = null;
  for (const instance of NITTER_INSTANCES) {
    try {
      const feed = await parser.parseURL(`${instance}/${encodeURIComponent(username)}/media/rss`);
      const tweets = feed.items
        .map((item) => {
          const statusMatch = item.link?.match(/status\/(\d+)/);
          if (!statusMatch) return null;
          const images = extractMedia(item);
          const author = item.creator ? String(item.creator).replace(/^@/, "") : username;
          // Mirrors only carry image posts, so text-only entries can't be detected here
          return {
            id: statusMatch[1],
            text: (item.title ?? "").replace(/\s+/g, " ").trim(),
            link: `https://x.com/${username}/status/${statusMatch[1]}`,
            author,
            avatar: feed.image?.url ?? null,
            images,
            publishedAt: item.isoDate ? new Date(item.isoDate) : new Date(),
            isRetweet: /@\w+/.test(item.title ?? "") && (item.title ?? "").startsWith("RT"),
            hasImage: images.length > 0,
          };
        })
        .filter(Boolean);
      return { tweets, source: `mirror ${instance}` };
    } catch (err) {
      lastError = err;
      console.error(`[twitter] feed source ${instance} failed: ${err.message}`);
    }
  }
  throw lastError ?? new Error("All public feed sources failed.");
}

export async function fetchLatestTweets(username, count = 20) {
  const client = getAuthenticatedClient();
  if (client) {
    try {
      const tweets = await fetchViaAuthenticated(username, count);
      if (tweets.length > 0) return { tweets, source: "authenticated account" };
    } catch (err) {
      console.error(`[twitter] authenticated fetch for @${username} failed: ${err.message}; trying mirrors`);
    }
  }
  const { tweets, source } = await fetchViaMirror(username);
  return { tweets, source };
}
