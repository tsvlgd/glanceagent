# GlanceAgent site

The landing page for GlanceAgent. Astro builds it to plain
static files. The interactive demo is a single React island that runs the
extension's own reducer from `extension/glanceagent@mehfooj.dev/lib/core`, so
the demo behaves like the real extension.

## Commands

Run from `site/`.

```bash
npm install          # once
npm run dev          # local dev server with hot reload
npm run build        # static output in dist/
npm run preview      # serve dist/ to check the production build
```

## Configuration

Every value that changes between deployments lives in `site.config.mjs`.

| Value | Default | Override |
| --- | --- | --- |
| Site URL (canonical and OG links) | placeholder | `SITE_URL` |
| Base path (subfolder hosting) | `/` | `BASE_PATH` |
| Promo video | none | `VIDEO_SRC`, `VIDEO_POSTER` |
| Repository link | `site.repoUrl` | edit the file |

## Deploy

The output in `dist/` is plain files, so any static host works.

**GitHub Pages** (workflow included): in the repository settings, open Pages and
set Source to GitHub Actions. Every push to `main` that touches `site/`,
`lib/core`, the icons or `scripts/get.sh` then builds and publishes the site.

**Cloudflare Pages, Netlify or Vercel**: import the repository and set

| Setting | Value |
| --- | --- |
| Root directory | `site` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Environment | `SITE_URL=https://your.domain` |

**Custom domain**: point the domain at the host, set `SITE_URL` to it and
leave `BASE_PATH` as `/`.

## Layout

```
site/
  site.config.mjs            deployment values
  astro.config.mjs           Astro setup
  src/pages/index.astro      the page and its text
  src/components/demo/       live demo, runs the extension's own state code
  src/components/features/   animated feature cards
  src/components/icons/      the agent icons, drawn with the extension's own sizes and signs
  src/components/stageshow/  the parts of the Stageshow kit in use (MIT, see its LICENSE)
  public/                    files served as they are (favicon, og.png, logos)
```

GSAP is used under its own no charge licence. It is not covered by this
project's licence.

## Trademarks

Claude and Claude Code are trademarks of Anthropic. OpenCode belongs to its
owners. GlanceAgent is an independent project and is not affiliated with
either.
