// The one place for every value that changes between deployments.
// Astro reads it in astro.config.mjs and the page reads it in src/.

export const site = {
  name: 'GlanceAgent',
  // Used for canonical and OG URLs.
  // Override at build time with SITE_URL (the GitHub Pages workflow does).
  url: process.env.SITE_URL || 'https://tsvlgd.github.io',
  // Path prefix when served from a subfolder, e.g. /glanceagent/ on
  // GitHub Pages. Override with BASE_PATH.
  base: process.env.BASE_PATH || '/',
  repoUrl: 'https://github.com/tsvlgd/glanceagent',
  repoDir: 'glanceagent',
  // Always the public address, also when the site is built for another place.
  installUrl: 'https://tsvlgd.github.io/glanceagent/get.sh',
  title: 'GlanceAgent: know when your AI agents need you',
  description:
    'A GNOME Shell extension that shows what your Claude Code and OpenCode sessions are doing as small moving icons in the top bar and on the desktop.',
  // Promo video. Leave src empty to leave the section out of the page.
  // Put the file in public/media/ and set src to 'media/<file>.mp4'.
  video: {
    src: process.env.VIDEO_SRC || '',
    poster: process.env.VIDEO_POSTER || '',
  },
};
