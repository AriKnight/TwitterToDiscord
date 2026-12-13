import { createHash, randomBytes } from "node:crypto";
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

const PUBLIC_BEARER_TOKEN =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

let authenticatedClient = null;
let authenticatedClientChecked = false;
let derivedApiKeyPromise = null;

function parseCookiePairs(cookieString) {
  const map = {};
  for (const part of cookieString.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) map[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return map;
}

// Rettiwt only accepts a base64-encoded cookie string that contains auth_token,
// ct0 and twid together. A bare auth_token is rejected as "Invalid
// authentication data", so we complete the missing cookies ourselves by asking
// x.com (which returns ct0 and the user's id for a valid auth_token session).
function cleanPastedToken(raw) {
  let val = raw.trim().replace(/^["']|["']$/g, "").replace(/[;,]+$/, "").trim();
  // If the whole browser cookie header was pasted, keep only auth_token's value
  const m = val.match(/auth_token\s*=\s*([A-Za-z0-9%_-]+)/);
  if (m) val = m[1];
  val = val.replace(/^["']+|["']+$/g, "");
  if (/\s/.test(val)) val = val.replace(/\s+/g, "");
  return val;
}

async function deriveApiKey(rawToken) {
  const token = cleanPastedToken(rawToken);
  // A real auth_token is 40 hex characters; anything else won't be accepted
  if (!/^[0-9a-fA-F]{40}$/.test(token)) {
    throw new Error(
      `the value doesn't look like an auth_token (expected 40 letters/digits, got ${token.length} characters` +
        `${/[^0-9a-zA-Z%_-]/.test(token) ? ", contains unusual characters" : ""}) — open x.com, press F12 -> Application -> Cookies -> https://x.com, and copy the exact value of the auth_token cookie`
    );
  }
  let cookieString = `auth_token=${token}`;
  const cookies = parseCookiePairs(cookieString);
  const wanted = ["auth_token", "ct0", "twid", "kdt"];
  const hasAll = () => cookies.auth_token && cookies.ct0 && cookies.twid;

  if (!hasAll()) {
    const headers = {
      authority: "x.com",
      "accept-language": "en-US,en;q=0.9",
      "cache-control": "no-cache",
      referer: "https://x.com",
      origin: "https://x.com",
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "x-twitter-active-user": "yes",
      "x-twitter-client-language": "en",
      "x-twitter-auth-type": "RespondAsUser",
      authorization: `Bearer ${PUBLIC_BEARER_TOKEN}`,
    };
    // x.com requires a ct0 CSRF token that matches the ct0 cookie. When only an
    // auth_token is pasted, there is no ct0 yet — generate one client-side like
    // the browser does, so the session check is accepted and x.com sets the
    // matching ct0 cookie in its response.
    if (!cookies.ct0) {
      cookies.ct0 = randomBytes(16).toString("hex");
    }
    headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    headers["x-csrf-token"] = cookies.ct0;
    let res;
    try {
      res = await fetch("https://x.com/i/api/1.1/account/verify_credentials.json", { headers });
    } catch (err) {
      throw new Error(`could not reach x.com to complete the sign-in (${err.cause?.code ?? err.message}) — check the machine's internet access`);
    }
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) {
        const k = pair.slice(0, i).trim();
        if (wanted.includes(k)) cookies[k] = pair.slice(i + 1).trim();
      }
    }
    if (!cookies.twid && res.ok) {
      const me = await res.json().catch(() => null);
      if (me?.id_str) cookies.twid = `"u=${me.id_str}"`;
    }
    if (!hasAll()) {
      // Distinguish "token refused" from "x.com changed something" so the
      // operator knows whether re-copying the cookie can help.
      const body = await res.json().catch(() => null);
      const xReason = body?.errors?.[0]?.message ? ` — x.com said: \"${body.errors[0].message}\" (code ${body.errors[0].code})` : "";
      if (res.status === 401 || res.status === 403) {
        throw new Error(`x.com refused the sign-in (HTTP ${res.status}${xReason}) — the auth_token is expired, was copied incorrectly, or X blocked the sign-in from this machine's IP; try re-copying the auth_token cookie after a fresh reload of x.com, and if it still fails, see README for the public-feed fallback`);
      }
      throw new Error(`x.com did not return a complete session (HTTP ${res.status}) — its sign-in flow may have changed`);
    }
  }
  const merged = wanted.filter((k) => cookies[k]).map((k) => `${k}=${cookies[k]};`).join("");
  return Buffer.from(merged).toString("base64");
}

async function getAuthenticatedClient() {
  const token = process.env.TWITTER_AUTH_TOKEN;
  if (!token) return null;
  if (!authenticatedClient && !authenticatedClientChecked) {
    authenticatedClientChecked = true;
    // Short fingerprint so the operator can confirm the bot is reading the
    // value they just pasted (first 4 chars are not enough to restore it).
    const raw = token.trim();
    const fp = createHash("sha256").update(raw).digest("hex").slice(0, 8);
    console.log(`[twitter] TWITTER_AUTH_TOKEN loaded: length ${raw.length}, fingerprint ${fp}`);
    try {
      derivedApiKeyPromise ??= deriveApiKey(token);
      const apiKey = await derivedApiKeyPromise;
      authenticatedClient = new Rettiwt({ apiKey });
      console.log("[twitter] using authenticated session from TWITTER_AUTH_TOKEN");
    } catch (err) {
      derivedApiKeyPromise = null;
      console.error(`[twitter] invalid TWITTER_AUTH_TOKEN (${err.message}); falling back to public feeds`);
      authenticatedClient = null;
    }
  }
  return authenticatedClient;
}

export async function verifySession() {
  if (!process.env.TWITTER_AUTH_TOKEN) {
    return { ok: false, message: "No TWITTER_AUTH_TOKEN set in .env — using public mirror feeds only." };
  }
  const client = await getAuthenticatedClient();
  if (!client) {
    return { ok: false, message: "Your Twitter token was rejected — see the console for details. Public mirror feeds are used in the meantime." };
  }
  try {
    const me = await client.user.details();
    await recordSession("user", me.userName ?? me.id);
    return { ok: true, username: me.userName, message: `Signed in as @${me.userName}.` };
  } catch (err) {
    const status = err.status ? ` (HTTP ${err.status})` : "";
    return { ok: false, message: `Signed in, but checking the account failed${status}: ${err.message}. Public mirror feeds are used until the next successful check.` };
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
  const client = await getAuthenticatedClient();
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
  const client = await getAuthenticatedClient();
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
