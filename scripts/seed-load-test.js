#!/usr/bin/env node
/* eslint-disable */
// ============================================================================
// seed-load-test — a ~1,000-user population for performance testing.
//
//   node scripts/seed-load-test.js
//
// NEVER run this against production. It refuses any SUPABASE_URL that is not
// localhost unless SEED_ALLOW_BRANCH=yes is set (for a Supabase BRANCH only).
//
// Users are created through the auth admin API (email pre-confirmed, so no
// emails are sent and no email rate limit applies). The content — profiles,
// follows, posts, swipes, comments, DMs — is deterministic pseudo-random SQL
// applied as the database superuser, so every trigger (counters, points,
// search vectors, notifications) fires exactly as in real use.
//
// Environment (all optional on a local stack):
//   SUPABASE_URL                auth server (default http://127.0.0.1:54321)
//   SUPABASE_SERVICE_ROLE_KEY   service key (defaults to the local demo key)
//   SEED_PSQL                   command that accepts SQL on stdin
//                               (default: docker exec -i supabase_db_phixr
//                                         psql -U postgres -d postgres ...)
//   SEED_USERS                  how many users (default 1000)
// ============================================================================
const { spawnSync } = require('node:child_process');
const { createClient } = require('@supabase/supabase-js');

const URL = process.env.SUPABASE_URL ?? 'http://127.0.0.1:54321';
// The standard local-development demo key (public knowledge, local only).
const KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU';
const N_USERS = Number(process.env.SEED_USERS ?? 1000);

const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(URL);
if (!isLocal && process.env.SEED_ALLOW_BRANCH !== 'yes') {
  console.error(`Refusing: ${URL} is not a local Supabase. For a BRANCH (never`);
  console.error('production!), set SEED_ALLOW_BRANCH=yes and point SEED_PSQL at it.');
  process.exit(1);
}

// Deterministic pseudo-random: same population every run.
let state = 20261201;
const rand = () => ((state = (state * 48271) % 2147483647) / 2147483647);
const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const WORDS = (
  'sunrise coffee marathon pottery skyline garden drizzle festival vinyl ' +
  'sketchbook harbour cycling sourdough aurora meadow terrier gallery ' +
  'brunch snowfall paddleboard allotment mixtape lighthouse ramen mural ' +
  'stargazing bouldering picnic weekend studio'
).split(' ');
const caption = () =>
  Array.from({ length: randInt(4, 10) }, () => pick(WORDS)).join(' ');

function sqlQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

async function ensureUsers(supabase) {
  console.log(`Creating up to ${N_USERS} users through the auth admin API…`);
  let created = 0, existed = 0;
  const BATCH = 20;
  for (let start = 1; start <= N_USERS; start += BATCH) {
    const jobs = [];
    for (let i = start; i < start + BATCH && i <= N_USERS; i++) {
      const email = `load-test-${String(i).padStart(4, '0')}@seed.phixr.test`;
      jobs.push(
        supabase.auth.admin
          .createUser({ email, password: `seed-only-${i}-pw`, email_confirm: true,
                        user_metadata: { load_test: true } })
          .then(({ error }) => {
            if (!error) created++;
            else if (/already/i.test(error.message)) existed++;
            else throw new Error(`${email}: ${error.message}`);
          }),
      );
    }
    await Promise.all(jobs);
    if ((start - 1) % 200 === 0) process.stdout.write(`  …${start + BATCH - 1}\r`);
  }
  console.log(`\nUsers: ${created} created, ${existed} already there.`);
}

function runSql(sql, label) {
  const cmd = process.env.SEED_PSQL
    ? ['bash', ['-c', process.env.SEED_PSQL]]
    : ['docker', ['exec', '-i', 'supabase_db_phixr', 'psql', '-U', 'postgres',
                  '-d', 'postgres', '-q', '-v', 'ON_ERROR_STOP=1', '-f', '-']];
  const res = spawnSync(cmd[0], cmd[1], { input: sql, encoding: 'utf8', maxBuffer: 1 << 28 });
  if (res.status !== 0) {
    console.error(res.stdout);
    console.error(res.stderr);
    throw new Error(`${label}: psql exited ${res.status}`);
  }
  return res.stdout.trim();
}

async function main() {
  const supabase = createClient(URL, KEY, { auth: { persistSession: false } });
  await ensureUsers(supabase);

  // Read the seeded users' ids back (works however they were created).
  const idRows = runSql(
    `copy (select id from auth.users where email like 'load-test-%@seed.phixr.test' order by email) to stdout`,
    'read user ids',
  );
  const users = idRows.split('\n').filter(Boolean);
  if (users.length === 0) throw new Error('no seeded users found');
  console.log(`Seeding content for ${users.length} users…`);

  // ---- generate the population -------------------------------------------
  const minors = new Set();
  const profiles = users.map((id, i) => {
    const minor = rand() < 0.1;
    if (minor) minors.add(id);
    const dob = minor ? `201${randInt(0, 2)}-0${randInt(1, 9)}-1${randInt(0, 9)}`
                      : `19${randInt(60, 99)}-0${randInt(1, 9)}-1${randInt(0, 9)}`;
    const isPrivate = rand() < 0.15;
    return `(${sqlQuote(id)}, 'load_user_${String(i + 1).padStart(4, '0')}', ` +
           `'Load User ${i + 1}', '${dob}', ${isPrivate})`;
  });

  // Deterministic ids make reruns idempotent (inserts are on-conflict-do-nothing).
  const seedUuid = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const posts = [];        // [id, userId, visibility]
  let postSeq = 0;
  users.forEach((id) => {
    const n = randInt(1, 9);
    for (let k = 0; k < n; k++) {
      const vis = rand() < 0.9 ? 'public' : 'private';
      const pid = seedUuid('aa', ++postSeq);
      posts.push({ pid, id, vis, days: randInt(0, 59), caption: caption() });
    }
  });

  const follows = new Set();
  users.forEach((a) => {
    const n = randInt(10, 40);
    for (let k = 0; k < n; k++) {
      const b = pick(users);
      if (b !== a) follows.add(`${a}|${b}`);
    }
  });

  const swipes = new Set();
  users.forEach((a) => {
    const n = randInt(40, 120);
    for (let k = 0; k < n; k++) {
      const p = pick(posts);
      if (p.id !== a) swipes.add(`${a}|${p.pid}|${rand() < 0.45 ? 'right' : 'left'}`);
    }
  });

  const comments = [];
  for (let k = 0; k < posts.length * 3; k++) {
    const p = pick(posts);
    const u = pick(users);
    if (u !== p.id) comments.push({ pid: p.pid, u, body: caption() });
  }

  // DMs: the age gate (tg_members_age_gate) only lets same-band users talk,
  // so pair adults with adults and minors with minors.
  const adults = users.filter((u) => !minors.has(u));
  const minorList = users.filter((u) => minors.has(u));
  const convos = [];
  for (let k = 0; k < 600; k++) {
    const pool = rand() < 0.9 || minorList.length < 2 ? adults : minorList;
    const a = pick(pool); const b = pick(pool);
    if (a === b) continue;
    const cid = seedUuid('cc', k + 1);
    const msgs = Array.from({ length: randInt(8, 20) }, (_, m) =>
      ({ from: m % 2 === 0 ? a : b, body: caption() }));
    convos.push({ cid, a, b, msgs });
  }

  // ---- apply in chunks, triggers and all ----------------------------------
  const chunk = (arr, size, f) => {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(f(arr.slice(i, i + size)));
    return out;
  };

  console.log(`  profiles: ${profiles.length}`);
  chunk(profiles, 500, (c) => runSql(
    `insert into public.profiles (id, handle, display_name, date_of_birth, is_private)
     values ${c.join(',')} on conflict (id) do nothing;`, 'profiles'));

  console.log(`  posts: ${posts.length}`);
  chunk(posts, 500, (c) => runSql(
    `insert into public.posts (id, user_id, media_url, thumbnail_url, media_type,
                               caption, visibility, moderation_status, created_at)
     values ${c.map((p) =>
       `(${sqlQuote(p.pid)}, ${sqlQuote(p.id)}, 'https://cdn.test/${p.pid}.jpg',
         'https://cdn.test/${p.pid}_t.jpg', 'image', ${sqlQuote(p.caption)},
         '${p.vis}', 'approved', now() - interval '${p.days} days')`).join(',')}
     on conflict (id) do nothing;`, 'posts'));

  const followRows = [...follows];
  console.log(`  follows: ${followRows.length}`);
  chunk(followRows, 1000, (c) => runSql(
    `insert into public.follows (follower_id, followee_id, status)
     values ${c.map((f) => { const [a, b] = f.split('|');
       return `(${sqlQuote(a)}, ${sqlQuote(b)}, 'accepted')`; }).join(',')}
     on conflict do nothing;`, 'follows'));

  const swipeRows = [...swipes];
  console.log(`  swipes: ${swipeRows.length}`);
  chunk(swipeRows, 1000, (c) => runSql(
    `insert into public.swipes (user_id, post_id, direction)
     values ${c.map((s) => { const [a, p, d] = s.split('|');
       return `(${sqlQuote(a)}, ${sqlQuote(p)}, '${d}')`; }).join(',')}
     on conflict do nothing;`, 'swipes'));

  // Comments have no natural key, so a rerun would duplicate them: skip the
  // section when the seeded posts already carry roughly their share.
  const commentCount = Number(runSql(
    `copy (select count(*) from public.comments c
            join public.posts p on p.id = c.post_id
            where p.id::text like 'aa000000-%') to stdout`, 'count comments'));
  if (commentCount >= comments.length * 0.8) {
    console.log(`  comments: already seeded (${commentCount}), skipping`);
  } else {
    console.log(`  comments: ${comments.length}`);
    chunk(comments, 500, (c) => runSql(
      `insert into public.comments (post_id, user_id, body)
       values ${c.map((x) =>
         `(${sqlQuote(x.pid)}, ${sqlQuote(x.u)}, ${sqlQuote(x.body)})`).join(',')}
       ;`, 'comments'));
  }

  console.log(`  conversations: ${convos.length}`);
  chunk(convos, 100, (c) => runSql(
    c.map((v) =>
      `insert into public.conversations (id, type, created_by)
         values (${sqlQuote(v.cid)}, 'direct', ${sqlQuote(v.a)}) on conflict (id) do nothing;
       insert into public.conversation_members (conversation_id, user_id)
         values (${sqlQuote(v.cid)}, ${sqlQuote(v.a)}), (${sqlQuote(v.cid)}, ${sqlQuote(v.b)})
         on conflict do nothing;
       insert into public.messages (conversation_id, sender_id, body_enc)
         select * from (values ${v.msgs.map((m) =>
           `(${sqlQuote(v.cid)}::uuid, ${sqlQuote(m.from)}::uuid, public._enc(${sqlQuote(m.body)}))`).join(',')}) nv
         where not exists (select 1 from public.messages
                           where conversation_id = ${sqlQuote(v.cid)});`,
    ).join('\n'), 'conversations'));

  console.log(runSql(
    `select 'users '||count(*) from public.profiles where handle like 'load_user_%';
     select 'posts '||count(*) from public.posts;
     select 'follows '||count(*) from public.follows;
     select 'swipes '||count(*) from public.swipes;
     select 'comments '||count(*) from public.comments;
     select 'messages '||count(*) from public.messages;
     select 'notifications '||count(*) from public.notifications;`, 'summary'));
  console.log('Done.');
}

main().catch((e) => { console.error(e); process.exit(1); });
