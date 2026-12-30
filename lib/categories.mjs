// The directory has no categories. They are derived from title, description and GitHub topics.
// Words match whole words only, "-" and "_" count as spaces. A trailing * matches any ending.
const RULES = {
  cad: 'cad, cadquery, freecad, openscad, blender, solidworks, autocad, onshape, kicad, pcb, eda, sketchup, rhino3d, 3d print*, 3d model*, 3d render*, 3d asset*, 3d scene*, dwg, dxf, bim, cnc, g code, slicer',
  image: 'design tool*, webflow, ux design, ui ux, landing page design, image generation, image edit*, image process*, generate images, edit images, images, photo*, figma, svg, design system*, ui design, graphic design, illustration*, diagram*, drawing*, wireframe*, video edit*, video generation, ai video, text to video, videos, gimp, inkscape, canva, logo*',
  browser: 'scrape, web content, headless, browser, browsers, browser automation, playwright, puppeteer, selenium, chrome devtools, web scrap*, scraping, scraper*, crawl*, web data, web pages, webpages, chromium',
  system: 'desktop commander, your own computer, terminal, linux, ubuntu, debian, arch linux, systemd, ssh, shell command*, terminal command*, command line, filesystem, file system, local files, computer use, desktop control, desktop automation, macos, windows desktop, powershell, homelab, home assistant, smart home',
  development: 'coding agents, code retrieval, code intelligence, code index, developer apis, up to date docs, swagger, postman, cypress, language server, flutter, nuxt, vite, vue, dependencies, sapui5, ui components, developer docs, github, gitlab, git, code review, codebase*, source code, debug*, ide, unit test*, test automation, testing, devtools, developer tools, developer documentation, code search, code analysis, static analysis, pull request*, unity, unreal, godot, openapi, npm, nuget, nextjs, svelte, react, android, ios, code quality, sdk docs',
  cloud: 'aws, azure, gcp, google cloud, cloudflare, kubernetes, docker, terraform, devops, observability, monitoring, deploy*, hosting, dns, serverless, incident*, logs, traces, infrastructure, vps',
  data: 'clickhouse, supabase, neo4j, chroma, dataverse, data pipeline*, data engineering, kql, microsoft fabric, graph database, sas code, database*, sql, postgres*, mysql, sqlite, mongodb, redis, bigquery, snowflake, data warehouse*, elasticsearch, power bi, business intelligence, vector database, odbc, analytics, dashboards, csv, tableau',
  office: 'monday, zapier, documents, forms, project tracking, issue tracking, email*, gmail, inbox, calendar*, slack, notion, jira, todo*, task management, project management, google workspace, google docs, google sheets, microsoft office, excel, spreadsheet*, word, powerpoint, pdf*, crm, meeting*, note taking, notes, whatsapp, telegram, invoice template*',
  search: 'search engines, statutes, case law, legal research, clinical trials, public records, open government, web search, search engine, research, papers, arxiv, wikipedia, news, knowledge base*, knowledge graph, encyclopedia, open data, patents, citations, scholarly',
  marketing: 'twitter, facebook, amazon, walmart, customer reviews, google reviews, brand*, social mcp, posts, newsletter*, sales, seo, marketing, ads, advertising, google ads, social media, instagram, tiktok, linkedin, youtube, keyword research, ai visibility, lead generation, campaign*, content marketing, ecommerce, shopify, search console',
  finance: 'finance, financial, stocks, stock market*, crypto*, bitcoin, solana, blockchain, payment*, invoic*, accounting, bookkeeping, trading, market data, tax, taxes, bank*, fintech, wallet*, defi, e invoicing',
  audio: 'music, audio, speech, voice, spotify, podcast*, text to speech, transcription, transcribe*, sound*, songs',
  security: 'security, vulnerabilit*, cybersecurity, threat*, malware, cve, compliance, password*, secrets, authentication, sso, guardrails, zero trust, osint, bitwarden, penetration test*',
  memory: 'agent memory, ai memory, persistent memory, long term memory, semantic memory, shared memory, memory for, project memory',
};
const compiled = Object.entries(RULES).map(([id, words]) => [id, new RegExp(`(?<![a-z0-9])(?:${words.split(', ').map((w) => w.replace('*', '[a-z]*')).join('|')})(?![a-z0-9])`, 'g')]);

export const categoryIds = Object.keys(RULES);

/** At most three categories per entry, best match first. The title counts most, topics least because many are keyword lists. */
export function categorize({ title = '', id = '', description = '', topics = [] }) {
  const norm = (s) => s.toLowerCase().replace(/[-_/.]+/g, ' ');
  const parts = [[norm(`${title} ${id.split('/').pop()}`), 3], [norm(description), 2], [topics.map(norm).join(' | '), 1]];
  return compiled
    .map(([name, re]) => [name, parts.reduce((n, [text, weight]) => n + new Set(text.match(re)).size * weight, 0)])
    .filter(([, score], _i, all) => score >= 2 && score * 2 >= Math.max(...all.map((a) => a[1])))
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
}
