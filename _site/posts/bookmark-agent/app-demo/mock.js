/* Prototype backend: serves the app's API from sample data in this browser tab.
   Nothing is sent anywhere; changes reset when the page reloads. */
(function () {
  const SEED = window.PKC_SEED;
  const KEY = "pkc-proto-v1";
  const clone = o => JSON.parse(JSON.stringify(o));
  let S;
  try { S = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch { S = null; }
  if (!S) {
    S = { bookmarks: clone(SEED.bookmarks), categories: clone(SEED.categories), digests: clone(SEED.digests),
          notes: [clone(SEED.note)], drafts: {}, nextId: 100, nextCat: 100, nextNote: 2 };
    // Shift sample dates so the newest item was saved about two hours ago.
    const t = s => new Date(s.replace(" ", "T") + "Z").getTime();
    const newest = Math.max(...S.bookmarks.map(b => t(b.created_at)));
    const shift = Date.now() - 2 * 3600e3 - newest;
    const fmt = ms => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
    const mv = s => s ? fmt(t(s) + shift) : s;
    S.bookmarks.forEach(b => { b.created_at = mv(b.created_at); if (b.summarized_at) b.summarized_at = mv(b.summarized_at); });
    S.digests.forEach(d => { d.run_at = mv(d.run_at); });
    S.notes.forEach(n => { ["created_at", "updated_at", "models_at", "debates_at", "questions_at"].forEach(k => n[k] = mv(n[k]));
      Object.values(n.answers).forEach(a => a.answered_at = mv(a.answered_at)); });
  }
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(S)); } catch {} };
  const now = () => new Date().toISOString().slice(0, 19).replace("T", " ");
  const wait = ms => new Promise(r => setTimeout(r, ms));

  const KIND = { arxiv: "paper", x: "post", instagram: "post", facebook: "post" };
  const DOMAINS = { "x.com": "x", "twitter.com": "x", "instagram.com": "instagram", "facebook.com": "facebook", "fb.watch": "facebook", "substack.com": "substack", "arxiv.org": "arxiv" };
  function platformOf(url) {
    let h = ""; try { h = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    for (const d in DOMAINS) if (h === d || h.endsWith("." + d)) return DOMAINS[d];
    return "web";
  }
  function normalize(url) {
    const u = new URL(url);
    const q = u.search.slice(1).split("&").filter(p => p && !/^(utm_[^=]*|fbclid|gclid)(=|$)/.test(p));
    return u.protocol + "//" + (u.username ? u.username + (u.password ? ":" + u.password : "") + "@" : "") + u.host.toLowerCase() + u.pathname + (q.length ? "?" + q.join("&") : "");
  }
  const cat = id => S.categories.find(c => c.id === id);
  const other = () => S.categories.find(c => c.name === "Other") || S.categories[S.categories.length - 1];
  function item(b) { const c = cat(b.category_id); return { ...b, category: c ? c.name : null, kind: KIND[b.platform] || "article", has_summary: !!b.summary }; }
  const listItem = b => { const { summary, ...rest } = item(b); return rest; };
  const ts = s => new Date(String(s).replace(" ", "T") + "Z").getTime();

  const SHELF_WORDS = [["Interpretability", /probe|sparse|autoencoder|circuit|steer|interpret|feature|activation/i],
    ["Alignment & oversight", /align|reward|decept|schem|oversight|chain.of.thought|monitor/i],
    ["Robustness & evaluations", /jailbreak|red.?team|eval|unlearn|robust/i],
    ["AI governance & policy", /govern|policy|regulat|law|compute/i],
    ["Machine learning", /learning|transformer|model|neural|train|rl\b|reinforce/i],
    ["AI tools & products", /tool|app|api|launch|product|code|github/i],
    ["Learning & careers", /career|course|advice|reading.list|phd|grad/i]];
  function shelfFor(text) {
    for (const [name, re] of SHELF_WORDS) { const c = S.categories.find(c => c.name === name); if (c && re.test(text)) return c.id; }
    return other().id;
  }
  function titleFrom(url) {
    try {
      const u = new URL(url); const parts = u.pathname.split("/").filter(Boolean);
      const last = decodeURIComponent(parts[parts.length - 1] || u.hostname).replace(/[-_]+/g, " ").replace(/\.\w+$/, "");
      return last.charAt(0).toUpperCase() + last.slice(1);
    } catch { return url; }
  }

  // study note view, ported from app/study_notes.py
  const HIDDEN = ["deep_answer_includes", "shallow_answer"];
  function view(n) {
    const sources = n.source_ids.map(id => S.bookmarks.find(b => b.id === id)).filter(Boolean)
      .map(b => { const it = item(b); return { id: it.id, title: it.title, url: it.url, platform: it.platform, kind: it.kind, has_summary: it.has_summary }; });
    const qs = (n.questions && n.questions.questions) || [];
    const publicQ = n.questions ? { ...n.questions, questions: qs.map((q, i) => { const o = { ...q }; HIDDEN.forEach(k => delete o[k]); o.number = i + 1; return o; }) } : null;
    const answers = {};
    for (const k in n.answers) { const a = n.answers[k], q = qs[k - 1] || {};
      answers[k] = { answer: a.answer, feedback: a.feedback, verdict: a.verdict, attempts: a.attempts, answered_at: a.answered_at, deep_answer_includes: q.deep_answer_includes, shallow_answer: q.shallow_answer }; }
    const answered = Object.values(answers).filter(a => a.feedback).length;
    let steps = ["models", "debates", "questions"].filter(k => n[k]).length;
    if (qs.length && answered >= qs.length) steps++;
    return { id: n.id, topic: n.topic, created_at: n.created_at, updated_at: n.updated_at, summarize_first: !!n.summarize_first,
      sources_ready: true, sources, steps: { models: n.models, debates: n.debates, questions: publicQ },
      step_times: { models: n.models_at, debates: n.debates_at, questions: n.questions_at }, answers,
      drafts: S.drafts[n.id] || {}, progress: { steps_done: steps, answered, questions: qs.length },
      limits: { answer_min: 1, answer_max: 4000 } };
  }
  const NOTE_STEPS = { 1: "models", 2: "debates", 3: "questions" };

  class HTTPError { constructor(status, detail) { this.status = status; this.detail = detail; } }
  const need = (x, msg) => { if (!x) throw new HTTPError(404, msg); return x; };

  async function handle(method, path, params, body) {
    let m;
    if (path === "/logout") return { ok: true };
    if (path === "/api/bookmarks" && method === "GET") {
      let rows = S.bookmarks.slice();
      const q = params.get("q"), platform = params.get("platform"), cid = params.get("category_id"), kind = params.get("kind"), sort = params.get("sort");
      for (const w of (q || "").toLowerCase().split(/\s+/).filter(Boolean))
        rows = rows.filter(b => ["title", "url", "author", "note", "text"].some(f => (b[f] || "").toLowerCase().includes(w)));
      if (platform) rows = rows.filter(b => b.platform === platform);
      if (cid !== null) rows = rows.filter(b => b.category_id === Number(cid));
      if (kind) rows = rows.filter(b => (KIND[b.platform] || "article") === kind);
      if (!q && !platform && cid === null && !kind && !sort) rows.sort((a, b) => b.id - a.id);
      else if (sort === "oldest") rows.sort((a, b) => ts(a.created_at) - ts(b.created_at) || a.id - b.id);
      else if (sort === "title") rows.sort((a, b) => (a.title || a.url).toLowerCase().localeCompare((b.title || b.url).toLowerCase()) || a.id - b.id);
      else rows.sort((a, b) => ts(b.created_at) - ts(a.created_at) || b.id - a.id);
      return rows.map(listItem);
    }
    if (path === "/api/bookmarks" && method === "POST") {
      const raw = String(body.url || "").trim();
      if (!/^https?:\/\//i.test(raw)) throw new HTTPError(400, "URL must start with http:// or https://");
      let url; try { url = normalize(raw); } catch { throw new HTTPError(400, "That doesn't look like a link"); }
      let b = S.bookmarks.find(x => x.url === url);
      await wait(700);
      if (b) { if (body.note) b.note = body.note; save(); return item(b); }
      const platform = platformOf(url), title = body.title || titleFrom(url);
      b = { id: S.nextId++, url, note: body.note || null, created_at: now(), platform, title, author: null,
            text: "This link was saved in the prototype. In the real app, its page text is extracted here.", image: null,
            status: "ready", error: null, category_id: null, category_set_by: null, summary_source: null, summary_model: null, summarized_at: null, summary: null };
      b.category_id = shelfFor(title + " " + url + " " + (b.note || "")); b.category_set_by = "ai";
      S.bookmarks.push(b); save(); return item(b);
    }
    if ((m = path.match(/^\/api\/bookmarks\/(\d+)(\/\w+)?$/))) {
      const b = need(S.bookmarks.find(x => x.id === Number(m[1])), "Bookmark not found"), sub = m[2];
      if (!sub && method === "GET") return item(b);
      if (!sub && method === "DELETE") { S.bookmarks = S.bookmarks.filter(x => x !== b); save(); return { ok: true }; }
      if (!sub && method === "PATCH") { need(cat(body.category_id), "No such shelf"); b.category_id = body.category_id; b.category_set_by = "user"; save(); return item(b); }
      if (sub === "/summarize") {
        if (b.summary && !(body && body.regenerate)) return item(b);
        await wait(1400);
        b.summary = { tldr: `${b.title || "This item"}: a pre-written sample summary, standing in for the one Claude writes in the real app.`,
          why_it_matters: "In the real app this explains, in two or three plain sentences, why the item is worth your time.",
          key_points: ["The real summary reads the page's text, or the full paper for arXiv links.", "It explains any jargon it uses.", "It's saved, so it costs one model call per item."],
          terms: [{ term: "TL;DR", meaning: "too long; didn't read: a short summary" }], caveats: ["Prototype text, not generated from the item."] };
        b.summary_source = "web article"; b.summary_model = "prototype"; b.summarized_at = now(); save(); return item(b);
      }
      if (sub === "/retry") return item(b);
    }
    if (path === "/api/import/facebook") throw new HTTPError(400, "Importing isn't available in this prototype.");
    if (path === "/api/categories" && method === "GET") {
      const cats = S.categories.map(c => ({ ...c, count: S.bookmarks.filter(b => b.category_id === c.id).length, is_fallback: c.name === "Other" }));
      return { all: S.bookmarks.length, unsorted: S.bookmarks.filter(b => b.category_id == null).length, categories: cats };
    }
    const shelfOut = c => ({ ...c, count: S.bookmarks.filter(b => b.category_id === c.id).length, is_fallback: c === other() });
    if (path === "/api/categories" && method === "POST") {
      const name = String(body.name || "").trim();
      if (!name) throw new HTTPError(422, "Shelf name can't be empty");
      if (S.categories.some(c => c.name.toLowerCase() === name.toLowerCase())) throw new HTTPError(409, `A shelf named "${name}" already exists`);
      const c = { id: S.nextCat++, name, description: body.description || "" };
      S.categories.splice(S.categories.indexOf(other()), 0, c); save(); return shelfOut(c);
    }
    if ((m = path.match(/^\/api\/categories\/(\d+)(\/resort)?$/))) {
      const c = need(cat(Number(m[1])), `No shelf with id ${m[1]}`);
      if (m[2]) { await wait(900); return { checked: 0, moved: 0, moved_here: 0 }; }
      if (method === "PATCH") {
        if (body.name != null) c.name = String(body.name).trim();
        if (body.description != null) c.description = body.description;
        if (body.position != null) { S.categories = S.categories.filter(x => x !== c); S.categories.splice(body.position, 0, c); }
        save(); return shelfOut(c);
      }
      if (method === "DELETE") {
        if (c === other()) throw new HTTPError(400, "The Other shelf can't be deleted");
        const to = cat(Number(params.get("move_to"))) || other();
        let moved = 0; S.bookmarks.forEach(b => { if (b.category_id === c.id) { b.category_id = to.id; moved++; } });
        S.categories = S.categories.filter(x => x !== c); save(); return { ok: true, moved, moved_to: shelfOut(to) };
      }
    }
    if (path === "/api/digests/latest") return { digests: S.digests };
    if (path === "/api/ask") {
      await wait(1600);
      const STOP = new Set(["what", "have", "saved", "about", "anything", "there", "which", "does", "with", "from", "that", "this", "show", "find", "library", "items", "things", "read", "should"]);
      const words = String(body.question || "").toLowerCase().split(/\W+/).filter(w => w.length > 3 && !STOP.has(w)).map(w => w.replace(/s$/, ""));
      const hits = S.bookmarks.map(b => ({ b, n: words.filter(w => ((b.title || "") + " " + (b.text || "") + " " + (b.note || "")).toLowerCase().includes(w)).length }))
        .filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, 3).map(x => x.b);
      const answer = hits.length
        ? "This is a prototype, so this answer is pre-written rather than generated. In the real app, Claude searches your library with tools and answers from what it finds. These saved items match your question: " + hits.map(b => `[${b.id}]`).join(", ") + "."
        : "This is a prototype, so this answer is pre-written. Nothing in the sample library matched your words. Try asking about probes, reward hacking or sparse autoencoders.";
      return { answer, steps: null, items: hits.map(b => ({ id: b.id, title: b.title, url: b.url, platform: b.platform })) };
    }
    if (path === "/api/study" && method === "GET") {
      return { notes: S.notes.map(n => { const v = view(n); return { id: n.id, topic: n.topic, created_at: n.created_at, updated_at: n.updated_at,
        source_count: v.sources.length, steps_done: v.progress.steps_done, answered: v.progress.answered, has_questions: !!n.questions,
        drafts: Object.keys(S.drafts[n.id] || {}).length }; }).sort((a, b) => ts(b.updated_at) - ts(a.updated_at)) };
    }
    if (path === "/api/study" && method === "POST") {
      const ids = (body.bookmark_ids || []).filter(id => S.bookmarks.some(b => b.id === id));
      if (!ids.length) throw new HTTPError(400, "Pick at least one saved item");
      const n = { id: S.nextNote++, topic: String(body.topic || "").trim() || "Untitled", created_at: now(), updated_at: now(), source_ids: ids, answers: {},
        models: null, debates: null, questions: null, models_at: null, debates_at: null, questions_at: null };
      S.notes.push(n); save(); return view(n);
    }
    if (path === "/api/study/bulk-delete") {
      const ids = body.ids || []; const deleted = ids.filter(id => S.notes.some(n => n.id === id));
      S.notes = S.notes.filter(n => !ids.includes(n.id)); save();
      return { deleted, not_found: ids.filter(id => !deleted.includes(id)), failed: [] };
    }
    if ((m = path.match(/^\/api\/study\/(\d+)(?:\/([\w-]+)(?:\/(\d+))?)?$/))) {
      const n = need(S.notes.find(x => x.id === Number(m[1])), "Study note not found"), sub = m[2], k = Number(m[3]);
      if (!sub && method === "GET") return view(n);
      if (!sub && method === "DELETE") { S.notes = S.notes.filter(x => x !== n); save(); return { ok: true }; }
      if (sub === "sources-ready") return view(n);
      if (sub === "steps") {
        const name = NOTE_STEPS[k];
        if (k > 1 && !n[NOTE_STEPS[k - 1]]) throw new HTTPError(409, `Finish step ${k - 1} first.`);
        if (n[name] && !(body && body.regenerate)) return view(n);
        await wait(2200);
        n[name] = clone(SEED.canned[name]); n[name + "_at"] = now(); n.updated_at = now();
        for (let j = k + 1; j <= 3; j++) { n[NOTE_STEPS[j]] = null; n[NOTE_STEPS[j] + "_at"] = null; }
        n.answers = {}; delete S.drafts[n.id]; save(); return view(n);
      }
      if (sub === "drafts") {
        S.drafts[n.id] = S.drafts[n.id] || {};
        const text = String(body.text || "");
        if (text.trim()) S.drafts[n.id][k] = { text, saved_at: now() }; else delete S.drafts[n.id][k];
        save(); return { q: k, text: text.trim() ? text : "", saved_at: text.trim() ? now() : null };
      }
      if (sub === "answers") {
        if (!n.questions) throw new HTTPError(409, "Finish step 3 first.");
        await wait(1800);
        const prev = n.answers[k];
        n.answers[k] = { answer: String(body.answer || "").trim(), feedback: clone(SEED.canned.feedback), verdict: SEED.canned.feedback.verdict,
          attempts: prev ? prev.attempts + 1 : 1, answered_at: now() };
        if (S.drafts[n.id]) delete S.drafts[n.id][k];
        n.updated_at = now(); save(); return view(n);
      }
    }
    throw new HTTPError(404, "Not available in this prototype");
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, opts = {}) {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const isApi = url.pathname.startsWith("/api/") || url.pathname === "/logout";
    if (!isApi) return realFetch(input, opts);
    const method = (opts.method || "GET").toUpperCase();
    let body = null; try { body = opts.body ? JSON.parse(opts.body) : null; } catch {}
    await wait(120);
    try {
      const data = await handle(method, url.pathname, url.searchParams, body || {});
      return new Response(JSON.stringify(data), { status: method === "POST" && /\/api\/(study|categories)$/.test(url.pathname) ? 201 : 200, headers: { "Content-Type": "application/json" } });
    } catch (e) {
      if (e instanceof HTTPError) return new Response(JSON.stringify({ detail: e.detail }), { status: e.status, headers: { "Content-Type": "application/json" } });
      throw e;
    }
  };
  window.PKC_RESET = () => { try { sessionStorage.removeItem(KEY); } catch {} location.href = "index.html"; };
})();
