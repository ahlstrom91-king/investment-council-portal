/* Investment Council Portal — Zero-Secrets GitHub API Client
 * Connects directly from the user's browser to the private repo
 * ahlstrom91-king/investment-council-reports via a Fine-Grained PAT
 * stored strictly in browser localStorage.
 */

const CONFIG = {
  owner: "ahlstrom91-king",
  repo: "investment-council-reports",
  branch: "main",
  workflowFile: "run-council-analysis.yml",
  indexPath: "reports/index.json",
  storageKeyToken: "ic_portal_github_pat_v1",
  storageKeyTheme: "ic_portal_theme_v1",
};

const state = {
  token: localStorage.getItem(CONFIG.storageKeyToken) || "",
  reports: [],
  activeReportId: null,
  filterType: "all",
  sortBy: "date",
  searchQuery: "",
  pollingTimer: null,
  activeRunId: null,
  activeRunTicker: "",
  activeRunStartedAt: null,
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
  if (btn) btn.textContent = theme === "dark" ? "Ljust läge" : "Mörkt läge";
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
  const data = await ghFetch(`/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}&_ts=${Date.now()}`);
  if (!data || !data.content) throw new Error(`Kunde inte läsa ${filePath}`);
  return decodeBase64Utf8(data.content);
}

/* -------------------- Connection & Library -------------------- */
function updateConnectionUI(connected, label) {
  const badge = el("conn-status");
  const text = el("conn-label");
  const dispatchBtn = el("btn-dispatch");
  if (connected) {
    badge.classList.add("connected");
    text.textContent = label || "Ansluten (Privat arkiv)";
    dispatchBtn.disabled = false;
  } else {
    badge.classList.remove("connected");
    text.textContent = "Ej ansluten";
    dispatchBtn.disabled = true;
  }
}

async function loadLibrary({ autoSelectLatest = false, selectId = null, selectTicker = null } = {}) {
  if (!state.token) {
    updateConnectionUI(false);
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
    renderReportList();

    if (selectTicker) {
      const needle = selectTicker.toUpperCase();
      const target = state.reports.find(
        (r) => (r.ticker || "").toUpperCase().includes(needle) || (r.id || "").toUpperCase().includes(needle)
      );
      if (target) {
        await openReport(target);
        return;
      }
    }
    if (selectId) {
      const target = state.reports.find((r) => r.id === selectId);
      if (target) {
        await openReport(target);
        return;
      }
    }
    if (autoSelectLatest && state.reports.length > 0) {
      await openReport(state.reports[0]);
    } else if (!state.activeReportId && state.reports.length > 0) {
      await openReport(state.reports[0]);
    }
  } catch (err) {
    updateConnectionUI(false);
    renderOnboarding(`Kunde inte ansluta till det privata rapportarkivet: ${err.message}`);
  }
}

function scoreClass(scoreNum) {
  if (typeof scoreNum !== "number") return "";
  if (scoreNum >= 65) return "high";
  if (scoreNum >= 55) return "mid";
  return "low";
}

function getFilteredReports() {
  const q = state.searchQuery.trim().toLowerCase();
  let list = state.reports.filter((r) => {
    if (state.filterType !== "all" && r.type !== state.filterType) return false;
    if (!q) return true;
    const hay = `${r.company} ${r.ticker} ${r.action} ${r.date}`.toLowerCase();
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

function renderReportList() {
  const ul = el("report-list");
  const countEl = el("library-count");
  const filtered = getFilteredReports();
  countEl.textContent = `${filtered.length} av ${state.reports.length} analyser`;

  if (filtered.length === 0) {
    ul.innerHTML = `<li style="padding: 18px 12px; color: var(--ink-muted); font-size: 0.85rem;">Inga matchande analyser hittades.</li>`;
    return;
  }

  ul.innerHTML = filtered
    .map((r) => {
      const active = r.id === state.activeReportId ? "active" : "";
      const sc = scoreClass(r.score_num);
      const scoreBadge = r.score_num != null ? `${r.score_num.toFixed(1).replace(".", ",")} / 100` : r.type === "scout" ? "Scout" : "Tema";
      return `
        <li>
          <button type="button" class="report-item ${active}" data-id="${escapeHtml(r.id)}">
            <div class="item-top">
              <span class="item-company">${escapeHtml(r.company)}</span>
              <span class="item-score ${sc}">${escapeHtml(scoreBadge)}</span>
            </div>
            <div class="item-meta">
              <span>${escapeHtml(r.ticker || r.type)}</span>
              <span>${escapeHtml(r.date || "")}</span>
            </div>
            <div class="item-action">${escapeHtml(r.action || "")}</div>
          </button>
        </li>`;
    })
    .join("");

  ul.querySelectorAll(".report-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rep = state.reports.find((x) => x.id === btn.dataset.id);
      if (rep) {
        openReport(rep);
        closeMobileDrawer();
      }
    });
  });
}

/* -------------------- Markdown Reader -------------------- */
async function openReport(report) {
  state.activeReportId = report.id;
  renderReportList();

  const pane = el("reader-pane");
  pane.innerHTML = `
    <div class="reader-sheet">
      <div style="display:flex; align-items:center; gap:10px; color:var(--ink-muted); padding: 24px 0;">
        <span class="spinner"></span>
        <span>Laddar rapport för ${escapeHtml(report.company)}...</span>
      </div>
    </div>`;

  try {
    const md = await fetchRepoFileText(report.path, state.latestSha || CONFIG.branch);
    const rawHtml = window.marked ? window.marked.parse(md) : `<pre>${escapeHtml(md)}</pre>`;
    const safeHtml = window.DOMPurify ? window.DOMPurify.sanitize(rawHtml) : rawHtml;
    const ghUrl = `https://github.com/${CONFIG.owner}/${CONFIG.repo}/blob/${CONFIG.branch}/${report.path}`;

    pane.innerHTML = `
      <article class="reader-sheet">
        <div class="report-toolbar">
          <div class="report-kpis">
            <div class="kpi-cell">
              <span class="kpi-label">Datum</span>
              <span class="kpi-value">${escapeHtml(report.date || "—")}</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Kurs</span>
              <span class="kpi-value">${escapeHtml(report.price || "—")}</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Poäng</span>
              <span class="kpi-value">${escapeHtml(report.score || "—")}</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">PW-IV</span>
              <span class="kpi-value">${escapeHtml(report.pw_iv || "—")}</span>
            </div>
          </div>
          <div class="toolbar-btns">
            <a class="btn btn-sm" href="${ghUrl}" target="_blank" rel="noopener">Öppna på GitHub</a>
            <button type="button" class="btn btn-sm" id="btn-print">Skriv ut / PDF</button>
          </div>
        </div>
        <div class="markdown-body" id="markdown-body">${safeHtml}</div>
      </article>`;

    // Wrap tables for horizontal mobile scrolling
    const body = el("markdown-body");
    body.querySelectorAll("table").forEach((tbl) => {
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      tbl.parentNode.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    });

    el("btn-print").addEventListener("click", () => window.print());
    pane.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    pane.innerHTML = `
      <div class="reader-sheet">
        <h2>Kunde inte ladda rapport</h2>
        <p style="color:var(--semantic-avoid);">${escapeHtml(err.message)}</p>
      </div>`;
  }
}

/* -------------------- Dispatch New Council Analysis -------------------- */
async function handleDispatchSubmit(e) {
  e.preventDefault();
  if (!state.token) {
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
    showRunTracker("queued", "Förfrågan skickad till CIO — väntar på GitHub Actions-kö...", null, []);
    startPollingRun(dispatchedAt);
  } catch (err) {
    showRunTracker(
      "failed",
      `Kunde inte starta analys: ${err.message} (Kontrollera att din token har behörigheten Actions: Read & Write.)`,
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
  const linkHtml = runUrl ? `<a href="${runUrl}" target="_blank" rel="noopener">Visa Actions-logg</a>` : "";

  const defaultSteps = [
    { label: "1. Köad", state: status === "queued" ? "active" : "done" },
    { label: "2. Fas 0: Marknadsdata", state: status === "in_progress" ? "active" : status === "completed" ? "done" : "" },
    { label: "3. CIO -> 6 Agenter + DA", state: status === "completed" ? "done" : "" },
    { label: "4. Publicera & visa rapport", state: status === "completed" ? "done" : "" },
  ];

  const chips = (steps && steps.length > 0 ? steps : defaultSteps)
    .map((s) => `<span class="step-chip ${s.state}">${escapeHtml(s.label)}</span>`)
    .join("");

  tracker.innerHTML = `
    <div class="run-header">
      <div class="run-title">${spinnerHtml}<span>${escapeHtml(message)}</span></div>
      <div class="run-meta">
        <span>Tid: ${elapsedStr}</span>
        ${linkHtml}
      </div>
    </div>
    <div class="run-steps">${chips}</div>`;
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
            `Klar! Ny analys för ${state.activeRunTicker} har publicerats och öppnas nu.`,
            matching.html_url,
            stepChips
          );
          await loadLibrary({ autoSelectLatest: true, selectTicker: state.activeRunTicker });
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
            : `Investment Council analyserar ${state.activeRunTicker} (CIO + 6 agenter + Djävulens Advokat)...`;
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
  const pane = el("reader-pane");
  el("report-list").innerHTML = `<li style="padding: 16px 12px; color: var(--ink-muted); font-size: 0.84rem;">Anslut din GitHub-token för att ladda ditt privata rapportarkiv.</li>`;
  el("library-count").textContent = "Ej ansluten";

  pane.innerHTML = `
    <div class="setup-card">
      <h2>Anslut ditt privata Investment Council-arkiv</h2>
      <p>
        Den här portalen ligger publikt på GitHub Pages utan någon privat data eller API-nyckel i koden.
        När du anger en begränsad GitHub-token nedan sparas den <strong>enbart lokalt i din webbläsare</strong>
        och läser/startar analyser direkt mot ditt privata repo <code>${CONFIG.owner}/${CONFIG.repo}</code>.
      </p>
      <ol class="setup-steps">
        <li>Skapa en <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Fine-Grained Personal Access Token</a> på GitHub.</li>
        <li>Under <em>Repository access</em>: välj <strong>Only select repositories</strong> &rarr; <code>investment-council-reports</code>.</li>
        <li>Under <em>Repository permissions</em>: sätt <strong>Contents: Read-only</strong> och <strong>Actions: Read and write</strong>.</li>
        <li><em>För full 7-agenters AI-analys i molnet:</em> lägg även in <code>ANTHROPIC_API_KEY</code> eller <code>GEMINI_API_KEY</code> under <em>Settings &rarr; Secrets and variables &rarr; Actions</em> i <code>investment-council-reports</code>.</li>
      </ol>
      <form id="onboard-token-form">
        <label for="onboard-token-input" style="font-size:0.84rem; font-weight:600;">GitHub Fine-Grained Token (PAT)</label>
        <div class="token-row">
          <input id="onboard-token-input" class="input-field input-ticker" type="password" placeholder="github_pat_..." required autocomplete="off" />
          <button type="submit" class="btn btn-primary">Anslut</button>
        </div>
        <div id="onboard-error" class="error-msg ${errorText ? "visible" : ""}">${escapeHtml(errorText)}</div>
      </form>
    </div>`;

  el("onboard-token-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = el("onboard-token-input").value.trim();
    if (!val) return;
    state.token = val;
    localStorage.setItem(CONFIG.storageKeyToken, val);
    await loadLibrary({ autoSelectLatest: true });
  });
}

function openSettingsModal() {
  el("modal-token-input").value = state.token || "";
  el("settings-modal").classList.add("open");
}

function closeSettingsModal() {
  el("settings-modal").classList.remove("open");
}

function openMobileDrawer() {
  el("library-rail").classList.add("open");
}

function closeMobileDrawer() {
  el("library-rail").classList.remove("open");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* -------------------- Bootstrap -------------------- */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  el("btn-theme").addEventListener("click", toggleTheme);
  el("btn-settings").addEventListener("click", openSettingsModal);
  el("btn-close-modal").addEventListener("click", closeSettingsModal);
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
    await loadLibrary({ autoSelectLatest: true });
  });

  el("btn-clear-token").addEventListener("click", () => {
    state.token = "";
    state.reports = [];
    state.activeReportId = null;
    localStorage.removeItem(CONFIG.storageKeyToken);
    closeSettingsModal();
    updateConnectionUI(false);
    renderOnboarding();
  });

  el("dispatch-form").addEventListener("submit", handleDispatchSubmit);

  el("input-search").addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderReportList();
  });

  el("select-sort").addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderReportList();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.filterType = btn.dataset.filter;
      renderReportList();
    });
  });

  el("btn-mobile-drawer").addEventListener("click", () => {
    el("library-rail").classList.toggle("open");
  });

  el("btn-refresh").addEventListener("click", () => loadLibrary({ selectId: state.activeReportId }));

  loadLibrary({ autoSelectLatest: true });
});
