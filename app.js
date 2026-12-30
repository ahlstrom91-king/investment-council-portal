/* Investment Council Portal — Private Banking & Editorial Client
 * Zero-secrets browser client connecting directly to private repo
 * ahlstrom91-king/investment-council-reports via Fine-Grained PAT in localStorage.
 */

const CONFIG = {
  owner: "ahlstrom91-king",
  repo: "investment-council-reports",
  branch: "main",
  workflowFile: "run-council-analysis.yml",
  indexPath: "reports/index.json",
  storageKeyToken: "ic_portal_github_pat_v1",
  storageKeyTheme: "ic_portal_theme_v1",
  storageKeyView: "ic_portal_archive_view_v1",
};

const state = {
  token: localStorage.getItem(CONFIG.storageKeyToken) || "",
  reports: [],
  latestSha: null,
  activeReportId: null,
  mode: "overview", // "overview" | "reader"
  archiveView: localStorage.getItem(CONFIG.storageKeyView) || "cards", // "cards" | "table"
  filterType: "all",
  sortBy: "date",
  searchQuery: "",
  pollingTimer: null,
  activeRunId: null,
  activeRunTicker: "",
  activeRunStartedAt: null,
  tocObserver: null,
};

const el = (id) => document.getElementById(id);

/* -------------------- Theme -------------------- */
function initTheme() {
  const saved = localStorage.getItem(CONFIG.storageKeyTheme) || "light";
  document.documentElement.setAttribute("data-theme", saved);
  updateThemeButton(saved);
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(CONFIG.storageKeyTheme, next);
  updateThemeButton(next);
}

function updateThemeButton(theme) {
  const btn = el("btn-theme");
  if (btn) btn.textContent = theme === "dark" ? "Elfenben" : "Nattläge";
}

/* -------------------- GitHub REST API -------------------- */
async function ghFetch(path, options = {}) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(options.headers || {}),
  };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const resp = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });
  if (resp.status === 204) return null;
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!resp.ok) {
    const msg = (data && data.message) || `GitHub API-fel (${resp.status})`;
    throw new Error(msg);
  }
  return data;
}

function decodeBase64Utf8(b64) {
  const bin = atob(b64.replace(/\n/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8").decode(bytes);
}

async function fetchLatestCommitSha() {
  const data = await ghFetch(`/repos/${CONFIG.owner}/${CONFIG.repo}/commits/${CONFIG.branch}?_ts=${Date.now()}`);
  return (data && data.sha) || CONFIG.branch;
}

async function fetchRepoFileText(filePath, ref = CONFIG.branch) {
  const encoded = encodeURIComponent(filePath).replace(/%2F/g, "/");
  const data = await ghFetch(
    `/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}&_ts=${Date.now()}`
  );
  if (!data || !data.content) throw new Error(`Kunde inte läsa ${filePath}`);
  return decodeBase64Utf8(data.content);
}

/* -------------------- Helpers & Classification -------------------- */
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function scoreTier(scoreNum) {
  if (typeof scoreNum !== "number") return "";
  if (scoreNum >= 62) return "high";
  if (scoreNum >= 52) return "mid";
  return "low";
}

function actionTier(actionText, scoreNum) {
  const txt = String(actionText || "").toLowerCase();
  if (txt.includes("exit") || txt.includes("sälj") || txt.includes("avoid") || txt.includes("undvik") || txt.includes("reduce") || txt.includes("trim")) {
    return "low";
  }
  if (txt.includes("strong buy") || txt.includes("köp") || txt.includes("accumulate") || txt.includes("hold")) {
    if (typeof scoreNum === "number" && scoreNum >= 60) return "high";
    return "mid";
  }
  return scoreTier(scoreNum);
}

function formatScore(scoreNum, type) {
  if (typeof scoreNum === "number") {
    return `${scoreNum.toFixed(1).replace(".", ",")} / 100`;
  }
  if (type === "scout") return "Scout";
  if (type === "thematic") return "Tema";
  return "—";
}

function updateConnectionUI(connected, label) {
  const badge = el("conn-status");
  const text = el("conn-label");
  const topDispatch = el("btn-open-dispatch");
  const heroDispatch = el("btn-hero-dispatch");
  if (connected) {
    badge.classList.add("connected");
    text.textContent = label || "Ansluten";
    if (topDispatch) topDispatch.disabled = false;
    if (heroDispatch) heroDispatch.disabled = false;
  } else {
    badge.classList.remove("connected");
    text.textContent = "Ej ansluten";
    if (topDispatch) topDispatch.disabled = true;
    if (heroDispatch) heroDispatch.disabled = true;
  }
}

/* -------------------- Data Loading & Routing -------------------- */
async function loadLibrary({ openId = null, openTicker = null, stayOnCurrent = false } = {}) {
  if (!state.token) {
    updateConnectionUI(false);
    showOverview(false);
    renderOnboarding();
    return;
  }

  try {
    const latestSha = await fetchLatestCommitSha();
    state.latestSha = latestSha;
    const raw = await fetchRepoFileText(CONFIG.indexPath, latestSha);
    const parsed = JSON.parse(raw);
    state.reports = Array.isArray(parsed.reports) ? parsed.reports : [];

    updateConnectionUI(true, `Ansluten · ${state.reports.length} rapporter`);
    updateArchiveLedger();
    renderArchive();

    if (openTicker) {
      const needle = openTicker.toUpperCase();
      const target = state.reports.find(
        (r) =>
          (r.ticker || "").toUpperCase().includes(needle) ||
          (r.id || "").toUpperCase().includes(needle)
      );
      if (target) {
        await openReport(target);
        return;
      }
    }

    if (openId) {
      const target = state.reports.find((r) => r.id === openId);
      if (target) {
        await openReport(target);
        return;
      }
    }

    const hashMatch = window.location.hash.match(/^#report\/(.+)$/);
    if (hashMatch) {
      const id = decodeURIComponent(hashMatch[1]);
      const target = state.reports.find((r) => r.id === id);
      if (target) {
        await openReport(target, { pushHash: false });
        return;
      }
    }

    if (stayOnCurrent && state.mode === "reader" && state.activeReportId) {
      const target = state.reports.find((r) => r.id === state.activeReportId);
      if (target) {
        await openReport(target, { pushHash: false });
        return;
      }
    }

    showOverview(false);
  } catch (err) {
    updateConnectionUI(false);
    showOverview(false);
    renderOnboarding(`Kunde inte ansluta till det privata rapportarkivet: ${err.message}`);
  }
}

function showOverview(pushHash = true) {
  state.mode = "overview";
  el("view-overview").classList.remove("hidden");
  el("view-reader").classList.add("hidden");
  el("reading-progress").style.width = "0%";
  disconnectTocObserver();
  if (pushHash && window.location.hash !== "" && window.location.hash !== "#overview") {
    history.pushState(null, "", "#overview");
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

/* -------------------- Archive Ledger & Filtering -------------------- */
function updateArchiveLedger() {
  const scored = state.reports.filter((r) => typeof r.score_num === "number" && r.score_num > 0);
  el("stat-total").textContent = `${state.reports.length} st`;

  if (scored.length > 0) {
    const top = [...scored].sort((a, b) => b.score_num - a.score_num)[0];
    const avg = scored.reduce((acc, r) => acc + r.score_num, 0) / scored.length;
    el("stat-top").textContent = `${top.company.split(" ")[0]} (${top.score_num.toFixed(1).replace(".", ",")})`;
    el("stat-avg").textContent = `${avg.toFixed(1).replace(".", ",")} / 100`;
  } else {
    el("stat-top").textContent = "—";
    el("stat-avg").textContent = "—";
  }

  const latest = [...state.reports].sort((a, b) => (b.date || "").localeCompare(a.date || ""))[0];
  el("stat-latest").textContent = latest && latest.date ? latest.date : "—";
}

function getFilteredReports() {
  const q = state.searchQuery.trim().toLowerCase();
  let list = state.reports.filter((r) => {
    if (state.filterType !== "all" && r.type !== state.filterType) return false;
    if (!q) return true;
    const hay = `${r.company} ${r.ticker} ${r.action} ${r.date} ${r.price} ${r.pw_iv}`.toLowerCase();
    return hay.includes(q);
  });

  if (state.sortBy === "score") {
    list = [...list].sort((a, b) => (b.score_num ?? -1) - (a.score_num ?? -1));
  } else if (state.sortBy === "alpha") {
    list = [...list].sort((a, b) => (a.company || "").localeCompare(b.company || "", "sv"));
  } else {
    list = [...list].sort(
      (a, b) =>
        (b.date || "").localeCompare(a.date || "") ||
        (a.readme_rank ?? 9999) - (b.readme_rank ?? 9999)
    );
  }
  return list;
}

function renderArchive() {
  const container = el("archive-content");
  const countEl = el("library-count");
  el("controls-bar").classList.remove("hidden");
  el("archive-ledger").classList.remove("hidden");

  const filtered = getFilteredReports();
  countEl.textContent = `Visar ${filtered.length} av ${state.reports.length} arkiverade analyser`;

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state">Inga analyser matchar din sökning eller ditt filter.</div>`;
    return;
  }

  if (state.archiveView === "table") {
    renderLeagueTable(container, filtered);
  } else {
    renderDossierCards(container, filtered);
  }
}

function renderDossierCards(container, list) {
  container.innerHTML = `
    <div class="dossier-grid">
      ${list
        .map((r) => {
          const tier = scoreTier(r.score_num);
          const vTier = actionTier(r.action, r.score_num);
          const pct = typeof r.score_num === "number" ? Math.min(100, Math.max(0, r.score_num)) : 0;
          const scoreLabel = formatScore(r.score_num, r.type);
          return `
            <button type="button" class="dossier-card ${tier ? `tier-${tier}` : ""}" data-id="${escapeHtml(r.id)}">
              <div class="card-eyebrow">
                <span class="card-ticker">${escapeHtml(r.ticker || (r.type === "scout" ? "SCOUT" : "TEMA"))}</span>
                <span>${escapeHtml(r.date || "—")}</span>
              </div>
              <h2 class="card-title">${escapeHtml(r.company)}</h2>
              <div class="card-score-block">
                <div class="card-score-head">
                  <span class="card-score-label">Council-poäng</span>
                  <span class="card-score-num">${escapeHtml(scoreLabel)}</span>
                </div>
                <div class="score-track">
                  <div class="score-fill ${tier}" style="width: ${pct}%"></div>
                </div>
              </div>
              <div class="card-metrics">
                <div class="metric-pair">
                  <span class="metric-k">Kurs vid analys</span>
                  <span class="metric-v">${escapeHtml(r.price || "—")}</span>
                </div>
                <div class="metric-pair">
                  <span class="metric-k">Inre värde (PW-IV)</span>
                  <span class="metric-v">${escapeHtml(r.pw_iv || "—")}</span>
                </div>
              </div>
              <div class="card-foot">
                <span class="verdict-pill ${vTier}" title="${escapeHtml(r.action || "")}">${escapeHtml(r.action && r.action !== "—" ? r.action : "Council-analys")}</span>
                <span class="card-open-cue">Läs dossier &rarr;</span>
              </div>
            </button>`;
        })
        .join("")}
    </div>`;

  container.querySelectorAll(".dossier-card").forEach((card) => {
    card.addEventListener("click", () => {
      const rep = state.reports.find((x) => x.id === card.dataset.id);
      if (rep) openReport(rep);
    });
  });
}

function renderLeagueTable(container, list) {
  container.innerHTML = `
    <div class="league-table-wrap">
      <table class="league-table">
        <thead>
          <tr>
            <th>#</th>
            <th>Bolag &amp; Ticker</th>
            <th>Datum</th>
            <th>Kurs</th>
            <th>PW-IV</th>
            <th>Council-poäng</th>
            <th>CIO-Beslut</th>
          </tr>
        </thead>
        <tbody>
          ${list
            .map((r, idx) => {
              const tier = scoreTier(r.score_num);
              const vTier = actionTier(r.action, r.score_num);
              const pct = typeof r.score_num === "number" ? Math.min(100, Math.max(0, r.score_num)) : 0;
              const numText =
                typeof r.score_num === "number"
                  ? r.score_num.toFixed(1).replace(".", ",")
                  : r.type === "scout"
                  ? "Scout"
                  : "Tema";
              return `
                <tr class="league-row" data-id="${escapeHtml(r.id)}" tabindex="0">
                  <td class="col-rank">${idx + 1}</td>
                  <td>
                    <span class="col-company-name">${escapeHtml(r.company)}</span>
                    <span class="col-company-ticker">${escapeHtml(r.ticker || r.type)}</span>
                  </td>
                  <td class="col-mono">${escapeHtml(r.date || "—")}</td>
                  <td class="col-mono">${escapeHtml(r.price || "—")}</td>
                  <td class="col-mono">${escapeHtml(r.pw_iv || "—")}</td>
                  <td>
                    <div class="table-score-cell">
                      <div class="table-score-bar">
                        <div class="score-fill ${tier}" style="width:${pct}%"></div>
                      </div>
                      <span class="table-score-val">${escapeHtml(numText)}</span>
                    </div>
                  </td>
                  <td>
                    <span class="verdict-pill ${vTier}">${escapeHtml(r.action || "—")}</span>
                  </td>
                </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>`;

  container.querySelectorAll(".league-row").forEach((row) => {
    const activate = () => {
      const rep = state.reports.find((x) => x.id === row.dataset.id);
      if (rep) openReport(rep);
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });
}

/* -------------------- Focused Editorial Reader -------------------- */
async function openReport(report, { pushHash = true } = {}) {
  state.mode = "reader";
  state.activeReportId = report.id;
  disconnectTocObserver();

  el("view-overview").classList.add("hidden");
  const reader = el("view-reader");
  reader.classList.remove("hidden");

  if (pushHash) {
    const targetHash = `#report/${encodeURIComponent(report.id)}`;
    if (window.location.hash !== targetHash) {
      history.pushState(null, "", targetHash);
    }
  }

  const ordered = getFilteredReports();
  const idx = ordered.findIndex((x) => x.id === report.id);
  const prevRep = idx > 0 ? ordered[idx - 1] : null;
  const nextRep = idx >= 0 && idx < ordered.length - 1 ? ordered[idx + 1] : null;

  reader.innerHTML = `
    <div class="reader-subbar">
      <div class="reader-subbar-inner">
        <div class="reader-nav-left">
          <button type="button" class="btn btn-subtle" id="btn-back-overview">&larr; Alla analyser</button>
        </div>
        <div class="reader-nav-right">
          <span class="spinner"></span>
          <span style="font-size:0.84rem; color:var(--ink-3);">Hämtar dossier för ${escapeHtml(report.company)}...</span>
        </div>
      </div>
    </div>`;

  el("btn-back-overview").addEventListener("click", () => showOverview(true));
  window.scrollTo({ top: 0, behavior: "instant" });

  try {
    const md = await fetchRepoFileText(report.path, state.latestSha || CONFIG.branch);
    const rawHtml = window.marked ? window.marked.parse(md) : `<pre>${escapeHtml(md)}</pre>`;
    const safeHtml = window.DOMPurify ? window.DOMPurify.sanitize(rawHtml) : rawHtml;
    const ghUrl = `https://github.com/${CONFIG.owner}/${CONFIG.repo}/blob/${CONFIG.branch}/${report.path}`;

    const tier = scoreTier(report.score_num);
    const pct = typeof report.score_num === "number" ? Math.min(100, Math.max(0, report.score_num)) : 0;
    const posText = idx >= 0 ? `Dossier ${idx + 1} av ${ordered.length}` : "";

    reader.innerHTML = `
      <div class="reader-subbar">
        <div class="reader-subbar-inner">
          <div class="reader-nav-left">
            <button type="button" class="btn btn-subtle" id="btn-back-overview">&larr; Alla analyser</button>
            ${posText ? `<span class="reader-pos">${escapeHtml(posText)}</span>` : ""}
          </div>
          <div class="reader-nav-right">
            <button type="button" class="btn btn-subtle" id="btn-prev-rep" ${prevRep ? "" : "disabled"}>&lsaquo; Föregående</button>
            <button type="button" class="btn btn-subtle" id="btn-next-rep" ${nextRep ? "" : "disabled"}>Nästa &rsaquo;</button>
            <a class="btn btn-subtle" href="${ghUrl}" target="_blank" rel="noopener">GitHub</a>
            <button type="button" class="btn btn-navy" id="btn-print">Skriv ut / PDF</button>
          </div>
        </div>
      </div>

      <header class="dossier-cover">
        <div class="container">
          <div class="cover-eyebrow-row">
            <span class="cover-ticker">${escapeHtml(report.ticker || "INVESTMENT COUNCIL")}</span>
            <span class="cover-date">Publicerad ${escapeHtml(report.date || "—")}</span>
          </div>
          <h1 class="cover-title">${escapeHtml(report.company)}</h1>
          <p class="cover-verdict-line">${escapeHtml(report.action || "Fullständig Investment Council-analys")}</p>
          <div class="cover-kpis">
            <div class="cover-kpi">
              <span class="cover-kpi-label">Aktuell kurs</span>
              <span class="cover-kpi-val">${escapeHtml(report.price || "—")}</span>
            </div>
            <div class="cover-kpi">
              <span class="cover-kpi-label">Council-poäng</span>
              <span class="cover-kpi-val">${escapeHtml(report.score || formatScore(report.score_num, report.type))}</span>
              ${
                typeof report.score_num === "number"
                  ? `<div class="cover-score-track"><div class="score-fill ${tier}" style="width:${pct}%"></div></div>`
                  : ""
              }
            </div>
            <div class="cover-kpi">
              <span class="cover-kpi-label">Sannolikhetsvägt värde (PW-IV)</span>
              <span class="cover-kpi-val">${escapeHtml(report.pw_iv || "—")}</span>
            </div>
            <div class="cover-kpi">
              <span class="cover-kpi-label">CIO-Beslut</span>
              <span class="cover-kpi-val">${escapeHtml(report.action || "—")}</span>
            </div>
          </div>
        </div>
      </header>

      <div class="container">
        <div class="reader-layout">
          <aside class="reader-toc" id="reader-toc" aria-label="Innehållsförteckning">
            <p class="toc-heading">Innehåll</p>
            <ul class="toc-list" id="toc-list"></ul>
          </aside>

          <article class="editorial-sheet">
            <div class="markdown-body" id="markdown-body">${safeHtml}</div>
          </article>
        </div>
      </div>`;

    const body = el("markdown-body");
    enhanceMarkdownBody(body);
    buildTableOfContents(body);

    el("btn-back-overview").addEventListener("click", () => showOverview(true));
    if (prevRep) el("btn-prev-rep").addEventListener("click", () => openReport(prevRep));
    if (nextRep) el("btn-next-rep").addEventListener("click", () => openReport(nextRep));
    el("btn-print").addEventListener("click", () => window.print());
  } catch (err) {
    reader.innerHTML = `
      <div class="reader-subbar">
        <div class="reader-subbar-inner">
          <button type="button" class="btn btn-subtle" id="btn-back-overview">&larr; Alla analyser</button>
        </div>
      </div>
      <div class="container" style="padding-top:32px;">
        <div class="onboarding-card">
          <h2>Kunde inte öppna rapporten</h2>
          <p style="color:var(--sem-low);">${escapeHtml(err.message)}</p>
        </div>
      </div>`;
    el("btn-back-overview").addEventListener("click", () => showOverview(true));
  }
}

function enhanceMarkdownBody(body) {
  // 1. Wrap financial tables for crisp horizontal scrolling
  body.querySelectorAll("table").forEach((tbl) => {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    tbl.parentNode.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
  });

  // 2. Transform GitHub alert blockquotes ([!WARNING], [!TIP], [!CAUTION], [!NOTE], [!IMPORTANT])
  const alertMap = {
    WARNING: { cls: "callout-warning", label: "Varning" },
    CAUTION: { cls: "callout-caution", label: "Kritisk Risk" },
    TIP: { cls: "callout-tip", label: "CIO-Rekommendation" },
    NOTE: { cls: "callout-note", label: "Notering" },
    IMPORTANT: { cls: "callout-important", label: "Viktigt" },
  };

  body.querySelectorAll("blockquote").forEach((bq) => {
    const firstP = bq.querySelector("p");
    if (!firstP) return;
    const match = firstP.innerHTML.match(/^\s*\[!(WARNING|CAUTION|TIP|NOTE|IMPORTANT)\]\s*(?:<br\s*\/?>|\n)?/i);
    if (!match) return;
    const kind = match[1].toUpperCase();
    const meta = alertMap[kind];
    if (!meta) return;

    bq.classList.add("callout", meta.cls);
    firstP.innerHTML = firstP.innerHTML.replace(match[0], "");
    const titleEl = document.createElement("span");
    titleEl.className = "callout-title";
    titleEl.textContent = meta.label;
    bq.insertBefore(titleEl, firstP);
  });
}

function buildTableOfContents(body) {
  const tocList = el("toc-list");
  const tocAside = el("reader-toc");
  const headings = Array.from(body.querySelectorAll("h2"));

  if (headings.length === 0) {
    tocAside.classList.add("hidden");
    return;
  }

  tocList.innerHTML = headings
    .map((h, i) => {
      const id = `sec-${i + 1}`;
      h.id = id;
      return `<li><a class="toc-link ${i === 0 ? "active" : ""}" href="#${id}" data-target="${id}">${escapeHtml(h.textContent.trim())}</a></li>`;
    })
    .join("");

  const links = Array.from(tocList.querySelectorAll(".toc-link"));
  links.forEach((lnk) => {
    lnk.addEventListener("click", (e) => {
      e.preventDefault();
      const target = document.getElementById(lnk.dataset.target);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  if ("IntersectionObserver" in window) {
    state.tocObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((entry) => entry.isIntersecting);
        if (!visible) return;
        links.forEach((l) => l.classList.toggle("active", l.dataset.target === visible.target.id));
      },
      { rootMargin: "-140px 0px -65% 0px", threshold: 0.01 }
    );
    headings.forEach((h) => state.tocObserver.observe(h));
  }
}

function disconnectTocObserver() {
  if (state.tocObserver) {
    state.tocObserver.disconnect();
    state.tocObserver = null;
  }
}

function updateReadingProgress() {
  if (state.mode !== "reader") return;
  const doc = document.documentElement;
  const scrollTop = window.scrollY || doc.scrollTop;
  const scrollable = Math.max(1, doc.scrollHeight - window.innerHeight);
  const pct = Math.min(100, Math.max(0, (scrollTop / scrollable) * 100));
  el("reading-progress").style.width = `${pct}%`;
}

/* -------------------- Dispatch New Council Analysis -------------------- */
function openDispatchModal() {
  if (!state.token) {
    openSettingsModal();
    return;
  }
  el("dispatch-modal").classList.add("open");
  setTimeout(() => el("input-ticker").focus(), 40);
}

function closeDispatchModal() {
  el("dispatch-modal").classList.remove("open");
}

async function handleDispatchSubmit(e) {
  e.preventDefault();
  if (!state.token) {
    closeDispatchModal();
    openSettingsModal();
    return;
  }
  const ticker = el("input-ticker").value.trim();
  const focus = el("input-focus").value.trim();
  const modelPref = el("select-model").value;
  if (!ticker) return;

  const btn = el("btn-dispatch");
  btn.disabled = true;
  btn.textContent = "Skickar till CIO...";

  try {
    const dispatchedAt = Date.now();
    await ghFetch(
      `/repos/${CONFIG.owner}/${CONFIG.repo}/actions/workflows/${CONFIG.workflowFile}/dispatches`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: CONFIG.branch,
          inputs: {
            ticker,
            focus,
            model_preference: modelPref,
          },
        }),
      }
    );

    state.activeRunTicker = ticker.toUpperCase();
    state.activeRunStartedAt = dispatchedAt;
    state.activeRunId = null;
    el("input-ticker").value = "";
    el("input-focus").value = "";
    closeDispatchModal();
    showRunTracker("queued", `Förfrågan för ${state.activeRunTicker} skickad till CIO — väntar på körning...`, null, []);
    startPollingRun(dispatchedAt);
  } catch (err) {
    closeDispatchModal();
    showRunTracker(
      "failed",
      `Kunde inte starta analys: ${err.message} (Kontrollera behörigheten Actions: Read & Write.)`,
      null,
      []
    );
  } finally {
    btn.disabled = false;
    btn.textContent = "Starta Investment Council";
  }
}

function showRunTracker(status, message, runUrl, steps) {
  const tracker = el("run-tracker");
  tracker.classList.add("visible");

  const elapsedSec = state.activeRunStartedAt
    ? Math.max(0, Math.round((Date.now() - state.activeRunStartedAt) / 1000))
    : 0;
  const elapsedStr = `${Math.floor(elapsedSec / 60)}m ${String(elapsedSec % 60).padStart(2, "0")}s`;

  const spinnerHtml = status === "queued" || status === "in_progress" ? `<span class="spinner"></span>` : "";
  const linkHtml = runUrl ? `<a href="${runUrl}" target="_blank" rel="noopener">Actions-logg</a>` : "";

  const defaultSteps = [
    { label: "1. Köad", state: status === "queued" ? "active" : "done" },
    { label: "2. Fas 0: Marknadsdata", state: status === "in_progress" ? "active" : status === "completed" ? "done" : "" },
    { label: "3. CIO + 6 Agenter + DA", state: status === "completed" ? "done" : "" },
    { label: "4. Publicera rapport", state: status === "completed" ? "done" : "" },
  ];

  const chips = (steps && steps.length > 0 ? steps : defaultSteps)
    .map((s) => `<span class="step-chip ${s.state}">${escapeHtml(s.label)}</span>`)
    .join("");

  tracker.innerHTML = `
    <div class="run-ribbon-inner">
      <div class="run-status-main">
        ${spinnerHtml}
        <span>${escapeHtml(message)}</span>
      </div>
      <div class="run-steps">${chips}</div>
      <div class="run-meta">
        <span>${elapsedStr}</span>
        ${linkHtml}
        ${status === "completed" || status === "failed" ? `<button type="button" class="btn btn-subtle" id="btn-dismiss-run" style="padding:3px 9px; font-size:0.74rem;">Stäng</button>` : ""}
      </div>
    </div>`;

  const dismiss = el("btn-dismiss-run");
  if (dismiss) dismiss.addEventListener("click", () => tracker.classList.remove("visible"));
}

function startPollingRun(dispatchedAt) {
  if (state.pollingTimer) clearInterval(state.pollingTimer);

  const poll = async () => {
    try {
      const runsData = await ghFetch(
        `/repos/${CONFIG.owner}/${CONFIG.repo}/actions/workflows/${CONFIG.workflowFile}/runs?per_page=5`
      );
      const runs = (runsData && runsData.workflow_runs) || [];
      const matching =
        (state.activeRunId && runs.find((r) => r.id === state.activeRunId)) ||
        runs.find((r) => new Date(r.created_at).getTime() >= dispatchedAt - 15000);

      if (!matching) {
        showRunTracker("queued", `CIO köar analys av ${state.activeRunTicker}...`, null, []);
        return;
      }

      state.activeRunId = matching.id;
      let stepChips = [];
      try {
        const jobsData = await ghFetch(`/repos/${CONFIG.owner}/${CONFIG.repo}/actions/runs/${matching.id}/jobs`);
        const job = jobsData && jobsData.jobs && jobsData.jobs[0];
        if (job && Array.isArray(job.steps)) {
          stepChips = job.steps
            .filter((s) => /^\d\./.test(s.name))
            .map((s) => ({
              label: s.name,
              state:
                s.conclusion === "success"
                  ? "done"
                  : s.conclusion === "failure"
                  ? "failed"
                  : s.status === "in_progress"
                  ? "active"
                  : "",
            }));
        }
      } catch {
        // Optional step detail
      }

      if (matching.status === "completed") {
        clearInterval(state.pollingTimer);
        state.pollingTimer = null;
        if (matching.conclusion === "success") {
          showRunTracker(
            "completed",
            `Klar! Ny dossier för ${state.activeRunTicker} har publicerats och öppnas nu.`,
            matching.html_url,
            stepChips
          );
          await loadLibrary({ openTicker: state.activeRunTicker });
        } else {
          showRunTracker(
            "failed",
            `Analysen för ${state.activeRunTicker} avslutades med status: ${matching.conclusion}.`,
            matching.html_url,
            stepChips
          );
        }
      } else {
        const label =
          matching.status === "queued"
            ? `CIO har köat analys av ${state.activeRunTicker}...`
            : `Investment Council analyserar ${state.activeRunTicker} (CIO + 6 agenter + blind DA)...`;
        showRunTracker(matching.status, label, matching.html_url, stepChips);
      }
    } catch (err) {
      showRunTracker("in_progress", `Uppdaterar status (${err.message})...`, null, []);
    }
  };

  poll();
  state.pollingTimer = setInterval(poll, 5500);
}

/* -------------------- Onboarding & Settings Modal -------------------- */
function renderOnboarding(errorText = "") {
  el("controls-bar").classList.add("hidden");
  el("archive-ledger").classList.add("hidden");
  el("library-count").textContent = "";

  el("archive-content").innerHTML = `
    <div class="onboarding-card">
      <p class="eyebrow">Privat Åtkomst</p>
      <h2>Anslut ditt Investment Council-arkiv</h2>
      <p>
        Denna portal innehåller inga privata uppgifter eller API-nycklar i koden.
        Ange din begränsade GitHub-token nedan — den sparas <strong>enbart lokalt i din webbläsare</strong>
        och ansluter direkt till <code>${CONFIG.owner}/${CONFIG.repo}</code>.
      </p>
      <ol class="setup-steps">
        <li>Skapa en <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Fine-Grained Personal Access Token</a> på GitHub.</li>
        <li>Under <em>Repository access</em>: välj <strong>Only select repositories</strong> &rarr; <code>investment-council-reports</code>.</li>
        <li>Under <em>Repository permissions</em>: sätt <strong>Contents: Read-only</strong> och <strong>Actions: Read and write</strong>.</li>
      </ol>
      <form id="onboard-token-form" class="editorial-form">
        <div class="form-group">
          <label for="onboard-token-input" class="form-label">GitHub Fine-Grained Token (PAT)</label>
          <div class="token-row">
            <input id="onboard-token-input" class="form-input form-input-mono" type="password" placeholder="github_pat_..." required autocomplete="off" />
            <button type="submit" class="btn btn-navy">Anslut arkiv</button>
          </div>
          <div id="onboard-error" class="error-msg ${errorText ? "visible" : ""}">${escapeHtml(errorText)}</div>
        </div>
      </form>
    </div>`;

  el("onboard-token-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = el("onboard-token-input").value.trim();
    if (!val) return;
    state.token = val;
    localStorage.setItem(CONFIG.storageKeyToken, val);
    await loadLibrary();
  });
}

function openSettingsModal() {
  el("modal-token-input").value = state.token || "";
  el("settings-modal").classList.add("open");
}

function closeSettingsModal() {
  el("settings-modal").classList.remove("open");
}

/* -------------------- Bootstrap -------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();

  // Sync saved view toggle (cards vs table)
  document.querySelectorAll(".vt-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.archiveView);
    btn.addEventListener("click", () => {
      state.archiveView = btn.dataset.view;
      localStorage.setItem(CONFIG.storageKeyView, state.archiveView);
      document.querySelectorAll(".vt-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderArchive();
    });
  });

  // Navigation
  el("brand-home").addEventListener("click", (e) => {
    e.preventDefault();
    showOverview(true);
  });

  window.addEventListener("hashchange", () => {
    const m = window.location.hash.match(/^#report\/(.+)$/);
    if (m) {
      const rep = state.reports.find((r) => r.id === decodeURIComponent(m[1]));
      if (rep && (state.mode !== "reader" || state.activeReportId !== rep.id)) {
        openReport(rep, { pushHash: false });
      }
    } else if (state.mode !== "overview") {
      showOverview(false);
    }
  });

  // Scroll progress
  window.addEventListener("scroll", updateReadingProgress, { passive: true });

  // Theme & Refresh
  el("btn-theme").addEventListener("click", toggleTheme);
  el("btn-refresh").addEventListener("click", () => loadLibrary({ stayOnCurrent: true }));

  // Dispatch Modal
  el("btn-open-dispatch").addEventListener("click", openDispatchModal);
  el("btn-hero-dispatch").addEventListener("click", openDispatchModal);
  el("btn-close-dispatch").addEventListener("click", closeDispatchModal);
  el("btn-cancel-dispatch").addEventListener("click", closeDispatchModal);
  el("dispatch-modal").addEventListener("click", (e) => {
    if (e.target === el("dispatch-modal")) closeDispatchModal();
  });
  el("dispatch-form").addEventListener("submit", handleDispatchSubmit);

  document.querySelectorAll(".chip-btn").forEach((chip) => {
    chip.addEventListener("click", () => {
      el("input-ticker").value = chip.dataset.ticker;
      el("input-ticker").focus();
    });
  });

  // Settings Modal
  el("btn-settings").addEventListener("click", openSettingsModal);
  el("btn-close-modal").addEventListener("click", closeSettingsModal);
  el("btn-cancel-settings").addEventListener("click", closeSettingsModal);
  el("settings-modal").addEventListener("click", (e) => {
    if (e.target === el("settings-modal")) closeSettingsModal();
  });

  el("modal-token-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = el("modal-token-input").value.trim();
    state.token = val;
    if (val) {
      localStorage.setItem(CONFIG.storageKeyToken, val);
    } else {
      localStorage.removeItem(CONFIG.storageKeyToken);
    }
    closeSettingsModal();
    await loadLibrary();
  });

  el("btn-clear-token").addEventListener("click", () => {
    state.token = "";
    state.reports = [];
    state.activeReportId = null;
    localStorage.removeItem(CONFIG.storageKeyToken);
    closeSettingsModal();
    updateConnectionUI(false);
    showOverview(false);
    renderOnboarding();
  });

  // Search, Filter & Sort
  el("input-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderArchive();
  });

  el("select-sort").addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderArchive();
  });

  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filterType = btn.dataset.filter;
      renderArchive();
    });
  });

  // Keyboard shortcuts (Esc closes modals; N opens new analysis when not typing)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeDispatchModal();
      closeSettingsModal();
    } else if (
      (e.key === "n" || e.key === "N") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) &&
      state.token
    ) {
      e.preventDefault();
      openDispatchModal();
    }
  });

  loadLibrary();
});
