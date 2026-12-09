import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import request from 'supertest';
import { acceptsHtml, isUnknownRoute, renderSeoHtml, seoMetaMiddleware } from './seo-meta';

const TEMPLATE = `<!doctype html><html><head>
<title>Accueil</title>
<meta name="description" content="Desc accueil" />
<meta name="robots" content="index, follow" />
<meta property="og:title" content="Accueil" />
<meta property="og:description" content="Desc accueil" />
</head><body><div id="root"></div></body></html>`;

describe('renderSeoHtml', () => {
  it('gives a public page its own title, description and canonical', () => {
    const html = renderSeoHtml(TEMPLATE, '/coiffeuse-a-domicile')!;
    expect(html).toContain('<title>Coiffeuse à domicile à Loos, Lille et alentours | Carla Création</title>');
    expect(html).toContain('content="Coiffeuse à domicile à Loos, Lille, Ronchin');
    expect(html).toMatch(/<link rel="canonical" href="[^"]*\/coiffeuse-a-domicile" \/>/);
    expect(html).toContain('index, follow');
  });

  it('serves the local-business data in the HTML, with the Google profile and Instagram, but no address', () => {
    const html = renderSeoHtml(TEMPLATE, '/')!;
    const match = html.match(/<script type="application\/ld\+json" data-seo="local-business">(.*?)<\/script>/s);
    expect(match).not.toBeNull();
    const data = JSON.parse(match![1]);
    expect(data['@type']).toEqual(['HairSalon', 'NailSalon']);
    expect(data.sameAs).toEqual(expect.arrayContaining(['https://maps.app.goo.gl/HUwixfRkZNx12YRP7', 'https://www.instagram.com/creationbycarla/']));
    expect(data).not.toHaveProperty('address');
    expect(data).not.toHaveProperty('geo');
    expect(match![1]).not.toContain('Clemenceau');
  });

  it('does not put the local-business data on private pages', () => {
    expect(renderSeoHtml(TEMPLATE, '/mon-compte')).not.toContain('ld+json');
  });

  it('escapes quotes so a title can never break the markup', () => {
    const html = renderSeoHtml(TEMPLATE, '/services')!;
    expect(html).toContain("pose d'ongles");
    expect(html).not.toContain('content="Tous mes tarifs"extra');
  });

  it('marks private pages noindex', () => {
    for (const p of ['/mon-compte', '/mon-rendez-vous/abc-123', '/verification-email', '/mot-de-passe-oublie']) {
      expect(renderSeoHtml(TEMPLATE, p)).toContain('noindex, nofollow');
    }
  });

  it('leaves unknown routes and the admin to the default handling', () => {
    expect(renderSeoHtml(TEMPLATE, '/admin')).toBeNull();
    expect(renderSeoHtml(TEMPLATE, '/une-page-inconnue')).toBeNull();
  });

  it('flags only genuinely unknown pages as 404', () => {
    expect(isUnknownRoute('/une-page-inconnue')).toBe(true);
    expect(isUnknownRoute('/services/truc')).toBe(true);
    for (const p of ['/', '/services', '/admin', '/cgv', '/mon-rendez-vous/abc', '/api/services', '/uploads/x', '/healthz', '/favicon.svg', '/assets/index-abc.js']) {
      expect(isUnknownRoute(p)).toBe(false);
    }
  });
});

describe('acceptsHtml', () => {
  it('serves the full page to browsers and to robots that accept anything', () => {
    expect(acceptsHtml('text/html,application/xhtml+xml,*/*;q=0.8')).toBe(true);
    expect(acceptsHtml('*/*')).toBe(true);
    expect(acceptsHtml(undefined)).toBe(true);
    expect(acceptsHtml('')).toBe(true);
  });

  it('leaves non-HTML requests (JSON, images) to the default handling', () => {
    expect(acceptsHtml('application/json')).toBe(false);
    expect(acceptsHtml('image/avif,image/webp')).toBe(false);
  });
});

describe('seoMetaMiddleware', () => {
  // Gabarit réel minimal, sans bundle de prérendu (dist-ssr absent) : la page
  // est servie avec ses balises mais sans contenu rendu, comme en repli.
  let app: express.Express;
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-meta-'));
    fs.mkdirSync(path.join(dir, 'dist'));
    fs.writeFileSync(path.join(dir, 'dist', 'index.html'), TEMPLATE);
    app = express();
    app.use(seoMetaMiddleware(path.join(dir, 'dist')));
    app.use((_req, res) => res.status(299).send('suite'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([['*/*'], ['text/html,application/xhtml+xml'], [undefined]])('serves a public page with its own tags for Accept %s', async (accept) => {
    const req = request(app).get('/services');
    const res = await (accept ? req.set('Accept', accept) : req.unset('Accept'));
    expect(res.status).toBe(200);
    expect(res.type).toBe('text/html');
    expect(res.text).toMatch(/<link rel="canonical" href="[^"]*\/services" \/>/);
  });

  it('answers 404 for an unknown page requested with */*', async () => {
    const res = await request(app).get('/nimporte-quoi').set('Accept', '*/*');
    expect(res.status).toBe(404);
  });

  it.each([
    ['/api/services', '*/*'],
    ['/assets/index.js', '*/*'],
    ['/robots.txt', '*/*'],
    ['/services', 'application/json'],
    ['/admin', '*/*'],
  ])('leaves %s (Accept %s) to the next handler', async (url, accept) => {
    const res = await request(app).get(url).set('Accept', accept);
    expect(res.status).toBe(299);
  });
});
