import "dotenv/config";
import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ChannelType } from "discord.js";
import { startPolling, stopPolling, forwardTweet, isTweetProcessed, markTweetProcessed, matchesFilters } from "./src/watcher.js";
import { fetchLatestTweets, verifySession } from "./src/twitter.js";
import { readSession } from "./src/session.js";
import { supabase } from "./src/supabase.js";

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
if (!DISCORD_TOKEN) {
  console.error(
    "Missing DISCORD_TOKEN in .env\n" +
    "1. Create an app at https://discord.com/developers/applications\n" +
    "2. Bot tab -> Reset Token -> copy it into .env as DISCORD_TOKEN\n" +
    "3. Invite the bot with the 'bot' + 'applications.commands' scopes (permissions: View Channel, Send Messages, Embed Links, Mention Everyone)"
  );
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

function parseWatchTarget(interaction) {
  let target = interaction.options.getString("account", true).trim().replace(/^@/, "");
  // Accept a profile or status URL and pull the handle out of it
  const urlMatch = target.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]+)/i);
  if (urlMatch) target = urlMatch[1];
  if (!/^[A-Za-z0-9_]{1,15}$/.test(target)) return null;
  return target.toLowerCase();
}

const MEDIA_FILTER_CHOICES = [
  { name: "Image posts only (default)", value: "image" },
  { name: "Text-only posts", value: "text" },
  { name: "Everything (text and images)", value: "all" },
];

async function listWatchesReply() {
  const { data, error } = await supabase.from("twitter_watches").select("*").order("created_at", { ascending: true });
  if (error) return { content: `Could not load the watch list: ${error.message}`, ephemeral: true };
  if (!data?.length) return { content: "No accounts are being watched yet. Use `/watch add` to add one.", ephemeral: true };
  const lines = data.map((w) => {
    const filter = w.media_filter === "text" ? "text-only" : w.media_filter === "all" ? "all posts" : "images only";
    const retweets = w.include_retweets ? ", retweets included" : "";
    return (
      `- **@${w.twitter_username}** -> <#${w.discord_channel_id}> (${filter}${retweets})` +
      (w.role_id ? ` — alerts <@&${w.role_id}>` : "")
    );
  });
  return { content: `**Watched accounts (${data.length})**\n${lines.join("\n")}`, ephemeral: true };
}

const commands = [
  new SlashCommandBuilder()
    .setName("watch")
    .setDescription("Forward posts from a Twitter/X account into this server")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Start watching a Twitter/X account")
        .addStringOption((o) => o.setName("account").setDescription("@handle, profile URL or post URL").setRequired(true))
        .addChannelOption((o) =>
          o.setName("channel").setDescription("Channel that receives the posts (defaults to the current channel)").addChannelTypes(ChannelType.GuildText)
        )
        .addRoleOption((o) => o.setName("role").setDescription("Role to mention as an alert on every new post"))
        .addStringOption((o) =>
          o.setName("media").setDescription("What to forward").addChoices(...MEDIA_FILTER_CHOICES)
        )
        .addBooleanOption((o) => o.setName("include_retweets").setDescription("Also forward retweets (default: no)"))
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Stop watching a Twitter/X account")
        .addStringOption((o) => o.setName("account").setDescription("@handle or profile URL to stop watching").setRequired(true))
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("List watched accounts")),
  new SlashCommandBuilder()
    .setName("testfetch")
    .setDescription("Preview the newest post from a Twitter/X account without saving anything")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((o) => o.setName("account").setDescription("@handle, profile URL or post URL").setRequired(true))
    .addStringOption((o) =>
      o.setName("media").setDescription("What to preview").addChoices(...MEDIA_FILTER_CHOICES)
    )
    .addBooleanOption((o) => o.setName("include_retweets").setDescription("Also preview retweets (default: no)")),
  new SlashCommandBuilder()
    .setName("twittersession")
    .setDescription("Check the signed-in Twitter/X account used for reading posts")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
].map((c) => c.toJSON());

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
  try {
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log("Slash commands registered");
  } catch (err) {
    console.error("Failed to register slash commands:", err.message);
  }
  if (process.env.TWITTER_AUTH_TOKEN) {
    const result = await verifySession();
    console.log(`[twitter] ${result.message}`);
  } else {
    console.log("[twitter] no TWITTER_AUTH_TOKEN in .env — using public mirror feeds only");
  }
  await startPolling(client);
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  try {
    if (interaction.commandName === "twittersession") {
      const saved = await readSession();
      if (!process.env.TWITTER_AUTH_TOKEN) {
        return await interaction.reply({
          content: "No Twitter account is connected. Set `TWITTER_AUTH_TOKEN` in the bot's .env file to sign in with your own account — until then posts are read through public mirror feeds, which are slower and sometimes unavailable.",
          ephemeral: true,
        });
      }
      return await interaction.reply({
        content: `Connected account: ${saved?.username ? `**@${saved.username}**` : "(checking...)"} — last verified ${saved?.verified_at ? new Date(saved.verified_at).toLocaleString() : "never"}. Posts are read directly through this account.`,
        ephemeral: true,
      });
    }

    if (interaction.commandName === "watch") {
      const sub = interaction.options.getSubcommand();

      if (sub === "list") {
        return await interaction.reply(await listWatchesReply());
      }

      if (sub === "remove") {
        const target = parseWatchTarget(interaction);
        if (!target) return await interaction.reply({ content: "That doesn't look like a valid Twitter handle.", ephemeral: true });
        const { error, count } = await supabase
          .from("twitter_watches")
          .delete()
          .eq("twitter_username", target);
        if (error) return await interaction.reply({ content: `Could not remove: ${error.message}`, ephemeral: true });
        await interaction.reply({ content: count ? `Stopped watching **@${target}**.` : `I wasn't watching **@${target}**.`, ephemeral: true });
        return;
      }

      // add
      const target = parseWatchTarget(interaction);
      if (!target) return await interaction.reply({ content: "That doesn't look like a valid Twitter handle. Use an @handle, a profile URL, or a post URL.", ephemeral: true });
      const channel = interaction.options.getChannel("channel") ?? interaction.channel;
      const role = interaction.options.getRole("role");
      const mediaFilter = interaction.options.getString("media") ?? "image";
      const includeRetweets = interaction.options.getBoolean("include_retweets") ?? false;

      const { data: existing } = await supabase
        .from("twitter_watches")
        .select("id")
        .eq("twitter_username", target)
        .maybeSingle();
      if (existing) return await interaction.reply({ content: `I'm already watching **@${target}**. Remove it first to change its settings.`, ephemeral: true });

      // Verify the account is reachable before saving anything
      await interaction.deferReply({ ephemeral: true });
      try {
        const { tweets } = await fetchLatestTweets(target);
        // Sanity-check that the chosen filter combination can ever match
        if (tweets.length > 0 && !tweets.some((t) => matchesFilters(t, { media_filter: mediaFilter, include_retweets: includeRetweets }))) {
          const note = mediaFilter === "image" && !includeRetweets
            ? "None of the recent posts were original image posts — you'll see a post here as soon as one appears."
            : "None of the recent posts matched your filter yet — I'll post here as soon as one does.";
          await interaction.editReply({ content: `Watching **@${target}** -> <#${channel.id}>. ${note}` });
          return;
        }
      } catch (err) {
        return await interaction.editReply({ content: `I couldn't read posts from **@${target}** right now (${err.message}). Nothing was saved — try again in a few minutes.` });
      }

      const { data: watch, error } = await supabase
        .from("twitter_watches")
        .insert({
          twitter_username: target,
          discord_channel_id: channel.id,
          role_id: role?.id ?? null,
          media_filter: mediaFilter,
          include_retweets: includeRetweets,
        })
        .select()
        .single();
      if (error) return await interaction.editReply({ content: `Could not save the watch: ${error.message}` });

      await startPolling(client);
      const filterLabel = mediaFilter === "text" ? "text-only posts" : mediaFilter === "all" ? "all posts (text + images)" : "image posts";
      return await interaction.editReply({
        content:
          `Now watching **@${target}** — forwarding ${filterLabel}${includeRetweets ? " plus retweets" : ""} to <#${channel.id}>.` +
          (role ? ` <@&${role.id}> will be mentioned on every new post.` : "") +
          ` New posts appear within about a minute.`,
      });
    }

    if (interaction.commandName === "testfetch") {
      const target = parseWatchTarget(interaction);
      if (!target) return await interaction.reply({ content: "That doesn't look like a valid Twitter handle.", ephemeral: true });
      const mediaFilter = interaction.options.getString("media") ?? "image";
      const includeRetweets = interaction.options.getBoolean("include_retweets") ?? false;
      await interaction.deferReply({ ephemeral: true });
      try {
        const { tweets, source } = await fetchLatestTweets(target);
        const matching = tweets.find((t) => matchesFilters(t, { media_filter: mediaFilter, include_retweets: includeRetweets }));
        if (!matching) {
          return await interaction.editReply({ content: `Reached **@${target}** via ${source}, but none of the recent posts matched your filter (media: ${mediaFilter}, retweets: ${includeRetweets ? "yes" : "no"}).` });
        }
        await forwardTweet(client, { discord_channel_id: interaction.channelId, role_id: null }, matching);
        return await interaction.editReply({ content: `Preview of the newest matching post from **@${target}** (read via ${source}) was posted above.` });
      } catch (err) {
        return await interaction.editReply({ content: `Couldn't read posts from **@${target}**: ${err.message}` });
      }
    }
  } catch (err) {
    console.error("Command error:", err);
    const reply = { content: "Something went wrong running that command.", ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.editReply(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  }
});

client.login(DISCORD_TOKEN);
