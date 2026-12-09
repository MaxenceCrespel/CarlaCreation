import type { NextFunction, Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { config } from '../config';
import { localBusinessJsonLd } from './local-business-schema';
import { injectRendered, renderPage } from './ssr';

// The site is a single-page app: every route used to be served the same
// index.html, and the title / description were only set once the JavaScript
// had run. Crawlers that don't run it well (Bing, link previews in WhatsApp
// or Facebook) therefore saw the homepage's tags on every page. This
// middleware serves each public route's own title, description and canonical
// straight in the HTML. The strings mirror the useSeo() calls of the matching
// pages (client/src/pages) — keep them in sync.
const SITE = 'Carla Création';
interface Meta {
  title: string;
  description: string;
  noindex?: boolean;
}

const PUBLIC: Record<string, Meta> = {
  '/': {
    title: `${SITE} — Coiffeuse à domicile et ongles, Loos & Lille`,
    description:
      "Carla Création, coiffeuse à domicile à Loos et Lille : coupe, balayage, couleur, chignon et mariage. Pose d'ongles, semi-permanent et nail art. Réservez en ligne.",
  },
  '/services': {
    title: `Tarifs coiffure et pose d'ongles à Loos, Lille | ${SITE}`,
    description:
      "Tous mes tarifs et durées de coiffeuse à Loos, près de Lille : coupe, coloration, balayage, brushing, pose d'ongles, semi-permanent, manucure et nail art.",
  },
  '/gallery': {
    title: `Réalisations coiffure et nail art à Loos, Lille | ${SITE}`,
    description: 'Coupes, colorations, balayages, manucures et nail art réalisés dans mon studio à Loos, près de Lille — découvrez mes réalisations en photos.',
  },
  '/booking': {
    title: `Rendez-vous coiffeuse et ongles à Loos, Lille | ${SITE}`,
    description: 'Réservez votre rendez-vous coiffeuse ou ongles en ligne à Loos, près de Lille (Hauts-de-France), 24h/24, en quelques clics.',
  },
  '/contact': {
    title: `Contact — Coiffeuse et ongles à Loos, près de Lille | ${SITE}`,
    description: "Téléphone, email et formulaire de contact de ma prestation de coiffeuse et d'ongles à Loos, près de Lille (Hauts-de-France).",
  },
  '/a-propos': {
    title: `À propos — Coiffeuse à domicile à Lille, Loos, Ronchin, Wattignies | ${SITE}`,
    description:
      'Carla Création, coiffeuse et prothésiste ongulaire à Loos : coupes femme, balayage, couleur, chignons et coiffures de mariage, à domicile autour de Lille ou au studio.',
  },
  '/coiffeuse-a-domicile': {
    title: `Coiffeuse à domicile à Loos, Lille et alentours | ${SITE}`,
    description:
      'Coiffeuse à domicile à Loos, Lille, Ronchin, Wattignies, Seclin, Tourcoing : coupe, balayage, couleur, chignon et coiffure de mariage chez vous. Réservation en ligne.',
  },
};

// Pages that must never be indexed (private by nature).
const PRIVATE_PREFIXES = ['/mon-compte', '/mon-rendez-vous', '/verification-email', '/mot-de-passe-oublie'];

// Other client-side routes that exist but need no custom meta tags.
const OTHER_ROUTES = ['/admin', '/mentions-legales', '/cgv', '/confidentialite'];

// True for a browser-style path the React app doesn't know: it must answer
// 404, not 200, or crawlers treat every junk URL as a (duplicate) real page.
export function isUnknownRoute(urlPath: string): boolean {
  if (/\.[a-z0-9]+$/i.test(urlPath)) return false; // a file request, not a page
  if (/^\/(api|uploads|img)(\/|$)|^\/healthz$/.test(urlPath)) return false; // handled by controllers
  if (PUBLIC[urlPath] || OTHER_ROUTES.includes(urlPath)) return false;
  return !PRIVATE_PREFIXES.some((p) => urlPath === p || urlPath.startsWith(`${p}/`));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function renderSeoHtml(template: string, urlPath: string): string | null {
  const meta = PUBLIC[urlPath];
  const isPrivate = PRIVATE_PREFIXES.some((p) => urlPath === p || urlPath.startsWith(`${p}/`));
  if (!meta && !isPrivate) return null;

  let html = template;
  if (meta) {
    const url = `${config.PUBLIC_ORIGIN}${urlPath === '/' ? '/' : urlPath}`;
    html = html
      .replace(/<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`)
      .replace(/<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${esc(meta.description)}" />`)
      .replace(/<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${esc(meta.title)}" />`)
      .replace(/<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${esc(meta.description)}" />`)
      .replace(
        '</head>',
        `    <link rel="canonical" href="${url}" />\n    <meta property="og:url" content="${url}" />\n    <script type="application/ld+json" data-seo="local-business">${localBusinessJsonLd()}</script>\n  </head>`,
      );
  } else {
    html = html.replace(/<meta name="robots" content="[^"]*" \/>/, '<meta name="robots" content="noindex, nofollow" />');
  }
  return html;
}

// Vrai pour les pages publiques qui ont leur propre titre/description : ce
// sont celles qu'on prérend (les pages privées restent construites par le
// navigateur, de toute façon en noindex).
export const isPrerenderedRoute = (urlPath: string): boolean => Boolean(PUBLIC[urlPath]);

// Une page est servie en HTML complet dès qu'on ne refuse pas le HTML :
// certains robots (moteurs de recherche IA, aperçus de liens) demandent
// « */* » ou rien du tout, et recevaient sinon la coquille vide de l'appli.
export function acceptsHtml(accept: string | undefined): boolean {
  return !accept || accept.includes('text/html') || accept.includes('*/*');
}

export function seoMetaMiddleware(clientDist: string) {
  const indexPath = path.join(clientDist, 'index.html');
  const ssrDir = path.join(clientDist, '..', 'dist-ssr');
  let template: string | null = null;
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method !== 'GET' || !acceptsHtml(req.headers.accept)) return next();
    try {
      template ??= fs.readFileSync(indexPath, 'utf8');
      const urlPath = req.path.replace(/\/+$/, '') || '/';
      const html = renderSeoHtml(template, urlPath);
      if (!html) {
        // The SPA's own 404 page is rendered client-side from this same HTML.
        if (!isUnknownRoute(urlPath)) return next();
        res.setHeader('Cache-Control', 'no-cache');
        res
          .status(404)
          .type('html')
          .send(template.replace(/<meta name="robots" content="[^"]*" \/>/, '<meta name="robots" content="noindex, nofollow" />'));
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      const page = isPrerenderedRoute(urlPath) ? await renderPage(ssrDir, urlPath) : null;
      res.type('html').send(page ? injectRendered(html, page.appHtml, page.preload) : html);
    } catch {
      next();
    }
  };
}
