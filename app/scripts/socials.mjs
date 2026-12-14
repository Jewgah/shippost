#!/usr/bin/env node
/**
 * socials.mjs - the connected socials of the weekly cycle (one approval session a week for every
 * network, then the Tue + Thu 9:00 slots post only what was approved), for its two scheduled scripts:
 *  - engine/generate.sh, on its plain Sunday run, runs `node app/scripts/socials.mjs` and drafts once per line;
 *  - app/scripts/post-next.mjs, on Tue + Thu, imports weeklyPairs and nextApproved below.
 * Which pairs: lib/brands.ts weeklyPairs (a keys file present, not marked not planned, not managedBy).
 *
 *   node app/scripts/socials.mjs    one JSON line per pair: {label, dir, env}, where `env` is what the
 *                                   app's Generate button gives engine/generate.sh for that project and
 *                                   channel (app/api/generate: SHIPPOST_CHANNEL, the channel's rules, and
 *                                   SHIPPOST_BRAND_DIR with the project's name, kind, site and repos)
 *
 * It reads the registry and checks that keys files exist; it never reads a key. Node >= 22.18.
 */
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LIB = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'lib');

// app/lib is written for Next: it imports `server-only` and its siblings without an extension. Node
// strips the types itself; this resolves those two, so the registry, the keys paths, the folders and
// the channel rules come from the app's own code, never a copy. Only a specifier Node could not
// resolve is retried with `.ts`.
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^\.\.?\//.test(spec)) return next(`${spec}.ts`, ctx);
      throw e;
    }
  },
});
const lib = (file) => import(pathToFileURL(join(LIB, file)).href);
// The app finds its config by walking up from the cwd; a scheduled script may run from anywhere, so it
// names the repo's own config.json (what generate.sh and post-next.mjs read) unless SHIPPOST_CONFIG is set.
process.env.SHIPPOST_CONFIG ||= join(LIB, '..', '..', 'config.json');

/** The weekly pairs, each with a label for logs and notifications: the project id (never a typed name) and the channel. */
export async function weeklyPairs() {
  const [{ weeklyPairs: pairs }, { CHANNEL_LABEL }] = await Promise.all([lib('brands.ts'), lib('channelMeta.ts')]);
  return pairs().map((p) => ({ ...p, label: `${p.brand.id} ${CHANNEL_LABEL[p.channel]}` }));
}

/**
 * What a Tue/Thu slot posts for one pair: the oldest queued item Jordan approved in that queue
 * (Instagram: one with media its poster can send), or null when there is none.
 */
export async function nextApproved({ brand, channel, main }) {
  const [{ listQueue }, { instagramCanPost }] = await Promise.all([lib('linkedinQueue.ts'), lib('channelRules.ts')]);
  return (
    listQueue(channel, main ? undefined : brand.id).find(
      (i) => i.status === 'queued' && i.approved === true && (channel !== 'instagram' || instagramCanPost(i))
    ) ?? null
  );
}

async function printSundayLines() {
  const [{ brandEnv }, { channelDir }, { rulesPrompt }, { isQueueChannel }] = await Promise.all([
    lib('brands.ts'),
    lib('channel.ts'),
    lib('channelRules.ts'),
    lib('channelMeta.ts'),
  ]);
  for (const p of await weeklyPairs()) {
    const dir = channelDir(p.channel, p.main ? undefined : p.brand.id);
    const env = {
      SHIPPOST_CHANNEL: p.channel,
      ...(isQueueChannel(p.channel) ? { SHIPPOST_CHANNEL_RULES: rulesPrompt(p.channel) } : {}),
      // The main project keeps today's folders: generate.sh picks <draftsDir>/<channel> from SHIPPOST_CHANNEL alone.
      ...brandEnv(p.main ? null : p.brand, dir),
    };
    console.log(JSON.stringify({ label: p.label, dir, env }));
  }
}

// Run only as a script: post-next.mjs (and the tests) import it.
const realPath = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) await printSundayLines();
