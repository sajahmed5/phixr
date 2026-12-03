// Puts the joinphixr.com landing page (web/landing/) at the site root, after the
// Expo web export:
//
//   dist/index.html  (Expo web app)  ->  dist/app.html
//   web/landing/index.html           ->  dist/index.html   (Supabase URL + anon key filled in)
//   web/landing/img/*                ->  dist/landing/img/*
//   web/landing/promote.html         ->  dist/promote.html  (Promote on the map, Stripe)
//
// vercel.json then sends every other path that isn't a real file to /app.html, so
// /login, /legal/..., /account-deletion, /reset-password, /auth/confirm, /u/..., /post/...
// and the rest of the web app work exactly as before. Only a fresh load of "/" shows
// the landing page; inside the web app, navigating to "/" still opens the feed.
//
// Wired into the Vercel build after patch-web-head.js.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const landing = path.join(root, 'web', 'landing');

function env(name) {
  if (process.env[name]) return process.env[name];
  // Local builds: fall back to .env (Vercel provides real environment variables).
  const file = path.join(root, '.env');
  if (fs.existsSync(file)) {
    const line = fs.readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith(name + '='));
    if (line) return line.slice(name.length + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  throw new Error(`[install-landing] ${name} is not set; the waitlist form would not work.`);
}

const appHtml = path.join(dist, 'index.html');
if (!fs.existsSync(appHtml)) throw new Error('[install-landing] dist/index.html missing; run expo export first.');
fs.renameSync(appHtml, path.join(dist, 'app.html'));

let html = fs.readFileSync(path.join(landing, 'index.html'), 'utf8');
html = html
  .replace('__SUPABASE_URL__', env('SUPABASE_URL'))
  .replace('__SUPABASE_ANON_KEY__', env('SUPABASE_ANON_KEY'));
fs.writeFileSync(path.join(dist, 'index.html'), html);

fs.cpSync(path.join(landing, 'img'), path.join(dist, 'landing', 'img'), { recursive: true });

// Promote on the map (3 December): businesses pay for a sponsored spot with Stripe at
// /promote (vercel.json points /promote here). Same public URL + key as the landing page.
let promote = fs.readFileSync(path.join(landing, 'promote.html'), 'utf8');
promote = promote
  .replace('__SUPABASE_URL__', env('SUPABASE_URL'))
  .replace('__SUPABASE_ANON_KEY__', env('SUPABASE_ANON_KEY'));
fs.writeFileSync(path.join(dist, 'promote.html'), promote);

console.log('[install-landing] landing page at /, web app moved to /app.html');
