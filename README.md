# Twitter to Discord Forwarder Bot

A Discord bot that watches one or more Twitter/X accounts and forwards their
new posts straight into a Discord channel you choose, with an optional role
mention for alerts.

## How it works

- If you connect your own Twitter account (below), the bot reads posts directly
  through it — fastest and most reliable. Otherwise it falls back to free
  public RSS mirrors of each watched account, polled once a minute. No paid
  Twitter API plan is needed either way.
- Every forwarded post is stored in a Supabase table, so posts are never sent
  twice — even after the bot restarts.
- The watch list (account, destination channel, alert role, filters) also lives
  in Supabase, so it survives restarts.
- The connected Twitter session is also tracked in the database, so you can see
  which account the bot is reading through and when it last checked out.

## Setup

1. Go to https://discord.com/developers/applications and create an application.
2. Open the **Bot** tab, click **Reset Token**, and paste the token into the
   `.env` file as `DISCORD_TOKEN=...`.
3. Connect your own Twitter/X account (recommended). In your browser, sign in
   to x.com, press F12, go to **Application -> Cookies -> https://x.com**, copy
   the value of the **`auth_token`** cookie, and paste it into `.env` as
   `TWITTER_AUTH_TOKEN=...`. The bot then signs in as your account to read
   posts. This is a read-only session — the bot never posts or likes anything.
4. In the **OAuth2 > URL Generator** tab, tick the `bot` and
   `applications.commands` scopes, and give the bot these permissions:
   **View Channel, Send Messages, Embed Links, Mention Everyone**
   (Mention Everyone is only needed if you use the alert role option).
5. Open the generated invite link to add the bot to your server.
6. Start the bot with `npm start`.

## Using it in Discord

The bot adds a `/watch` command (usable by members with **Manage Server**):

| Command | What it does |
| --- | --- |
| `/watch add account:@handle` | Start forwarding image posts from that account into the current channel |
| `/watch add account:@handle channel:#news role:@Ping` | Forward to a chosen channel and mention a role on every new post |
| `/watch add account:@handle media:text` | Forward only text-only posts (`image` = images only, `all` = everything) |
| `/watch add account:@handle include_retweets:yes` | Also forward retweets (off by default) |
| `/watch remove account:@handle` | Stop watching that account |
| `/watch list` | Show every watched account, its channel, filters and alert role |
| `/testfetch account:@handle` | Preview the newest matching post without saving anything |
| `/twittersession` | Show which Twitter account the bot is signed in as, and when it last verified |

Notes:

- It accepts an `@handle`, a profile URL, or a post URL — the handle is pulled
  out automatically.
- Only the newest unprocessed matching post is forwarded per poll, so if the
  bot was offline for a while you get the latest post rather than a flood.
- Without a connected Twitter account, the public mirrors only expose image
  posts — the `media:text` and `media:all` filters work fully once you connect
  your own account.
- If your Twitter token stops working (tokens can be rotated by X), the bot
  automatically falls back to the public mirrors and tells you in the console.
