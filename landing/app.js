/* Command Center landing — all interactions, no dependencies. */
(function () {
  "use strict";

  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var live = $("#liveRegion");
  function announce(msg) {
    if (!live) return;
    live.textContent = "";
    window.setTimeout(function () { live.textContent = msg; }, 40);
  }

  /* ------------------------------------------------------------------ *
   * Header: scrolled state, mobile menu, scroll spy
   * ------------------------------------------------------------------ */
  var header = $("#siteHeader");
  var menuBtn = $("#menuBtn");
  var mobileMenu = $("#mobileMenu");
  var navLinks = $$("[data-nav]");
  var spySections = navLinks
    .map(function (a) {
      var id = (a.getAttribute("href") || "").replace("#", "");
      var el = document.getElementById(id);
      return el ? { link: a, el: el } : null;
    })
    .filter(Boolean);

  function setMenu(open) {
    if (!menuBtn || !mobileMenu) return;
    menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    menuBtn.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    mobileMenu.hidden = !open;
    document.body.classList.toggle("is-locked", open);
  }
  if (menuBtn && mobileMenu) {
    menuBtn.addEventListener("click", function () {
      setMenu(menuBtn.getAttribute("aria-expanded") !== "true");
    });
    $$("a", mobileMenu).forEach(function (a) {
      a.addEventListener("click", function () { setMenu(false); });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menuBtn.getAttribute("aria-expanded") === "true") {
        setMenu(false);
        menuBtn.focus();
      }
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 1024 && menuBtn.getAttribute("aria-expanded") === "true") setMenu(false);
    });
  }

  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      ticking = false;
      var y = window.scrollY || window.pageYOffset || 0;
      if (header) header.classList.toggle("is-scrolled", y > 16);
      var active = null;
      for (var i = 0; i < spySections.length; i += 1) {
        var r = spySections[i].el.getBoundingClientRect();
        if (r.top <= 170 && r.bottom > 170) active = spySections[i].link;
      }
      navLinks.forEach(function (a) {
        a.classList.toggle("is-active", a === active);
        if (a === active) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  onScroll();

  /* ------------------------------------------------------------------ *
   * Scroll reveal + stat counters
   * ------------------------------------------------------------------ */
  var revealEls = $$("[data-reveal]");
  if ("IntersectionObserver" in window && !reduceMotion) {
    var revealObs = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-inview");
            revealObs.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 },
    );
    revealEls.forEach(function (el) { revealObs.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add("is-inview"); });
  }

  var counters = $$("[data-count]");
  function runCounter(el) {
    var target = parseInt(el.getAttribute("data-count"), 10) || 0;
    if (reduceMotion || target === 0) {
      el.textContent = String(target);
      return;
    }
    var started = null;
    var dur = 1100;
    function step(ts) {
      if (started === null) started = ts;
      var t = Math.min(1, (ts - started) / dur);
      var eased = 1 - Math.pow(1 - t, 3);
      el.textContent = String(Math.round(target * eased));
      if (t < 1) window.requestAnimationFrame(step);
      else el.textContent = String(target);
    }
    el.textContent = "0";
    window.requestAnimationFrame(step);
  }
  if (counters.length && "IntersectionObserver" in window) {
    var countObs = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            runCounter(entry.target);
            countObs.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.4 },
    );
    counters.forEach(function (el) { countObs.observe(el); });
  }

  /* ------------------------------------------------------------------ *
   * Pointer glow (cursor light + bento cards)
   * ------------------------------------------------------------------ */
  var finePointer = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
  var glow = $("#cursorGlow");
  if (finePointer && !reduceMotion && glow) {
    var gx = 0, gy = 0, gPending = false;
    window.addEventListener(
      "pointermove",
      function (e) {
        gx = e.clientX;
        gy = e.clientY;
        glow.classList.add("is-on");
        if (gPending) return;
        gPending = true;
        window.requestAnimationFrame(function () {
          gPending = false;
          glow.style.transform = "translate3d(" + gx + "px," + gy + "px,0)";
        });
      },
      { passive: true },
    );
    document.addEventListener("pointerleave", function () { glow.classList.remove("is-on"); });
  }
  if (finePointer && !reduceMotion) {
    $$(".bcard").forEach(function (card) {
      card.addEventListener("pointermove", function (e) {
        var r = card.getBoundingClientRect();
        card.style.setProperty("--mx", e.clientX - r.left + "px");
        card.style.setProperty("--my", e.clientY - r.top + "px");
      });
    });
  }

  /* ------------------------------------------------------------------ *
   * Copy buttons
   * ------------------------------------------------------------------ */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard
        .writeText(text)
        .then(function () { return true; })
        .catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }
  function legacyCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  $$("[data-copy]").forEach(function (btn) {
    var value = btn.getAttribute("data-copy") || "";
    var customLabel = btn.getAttribute("data-copied-label");
    var labelEl = btn.querySelector(".term-cmd");
    var originalLabel = labelEl ? labelEl.textContent : "";
    var stateUse = btn.querySelector(".cb-state use, .copy-state use");
    var resetTimer = null;
    btn.addEventListener("click", function () {
      var done = function (ok) {
        if (!ok) {
          announce("Copy failed — select the text and copy manually.");
          return;
        }
        btn.classList.add("is-copied");
        if (customLabel && labelEl) labelEl.textContent = customLabel;
        if (stateUse) stateUse.setAttribute("href", "#i-check");
        announce("Copied to clipboard: " + value);
        window.clearTimeout(resetTimer);
        resetTimer = window.setTimeout(function () {
          btn.classList.remove("is-copied");
          if (labelEl) labelEl.textContent = originalLabel;
          if (stateUse) stateUse.setAttribute("href", "#i-copy");
        }, 2400);
      };
      var p = copyText(value);
      if (p && typeof p.then === "function") p.then(done);
      else done(p);
    });
  });

  /* ------------------------------------------------------------------ *
   * Hero deck — claimed vs audited, re-run audit
   * ------------------------------------------------------------------ */
  var deck = $("#heroDeck");
  if (deck) {
    var DECK_TASKS = [
      { name: "Auth & sessions", w: 3, verdict: "Verified", pct: 100, tone: "ok", icon: "✓" },
      { name: "Billing webhooks", w: 2, verdict: "Partial", pct: 55, tone: "warn", icon: "~" },
      { name: "Realtime presence", w: 2, verdict: "Partial", pct: 30, tone: "warn", icon: "~" },
      { name: "Docs & onboarding", w: 1, verdict: "Not done", pct: 0, tone: "bad", icon: "×" }
    ];
    var CAPTION_AUDITED = "An agent inspected the real repo and tests — not just what was claimed.";
    var CAPTION_CLAIMED = "What the agents reported — self-reported, not yet checked.";
    var elBadge = $("#deckBadge");
    var elCaption = $("#deckCaption");
    var elScore = $("#deckScore");
    var elScoreLabel = $("#deckScoreLabel");
    var elDelta = $("#deckDelta");
    var elDone = $("#deckDone");
    var elDoneLabel = $("#deckDoneLabel");
    var elOver = $("#deckOver");
    var elOverStat = $("#deckOverStat");
    var elOverLabel = elOverStat ? elOverStat.querySelector("span") : null;
    var elBarClaimed = $("#deckBarClaimed");
    var elBarAudited = $("#deckBarAudited");
    var elClaimedPct = $("#deckClaimedPct");
    var elAuditedPct = $("#deckAuditedPct");
    var elFootnote = $("#deckFootnote");
    var elRun = $("#deckRun");
    var elRunLabel = $("#deckRunLabel");
    var elTasks = $$("#deckTasks li", deck);
    var viewBtns = $$("[data-view-btn]", deck);
    var scanning = false;

    var FOOTNOTE_AUDITED = "Weighted by task size: (3×100 + 2×55 + 2×30 + 1×0) ÷ 8";
    var FOOTNOTE_CLAIMED = "Self-reported status. Re-run the audit to replace it with checked numbers.";

    function renderTasks(claimed) {
      elTasks.forEach(function (li, i) {
        var t = DECK_TASKS[i];
        var pct = claimed ? 100 : t.pct;
        li.setAttribute("data-tone", claimed ? "claimed" : t.tone);
        li.querySelector(".t-ico").textContent = claimed ? "✓" : t.icon;
        li.querySelector(".t-verdict").textContent = claimed ? "Done" : t.verdict;
        li.querySelector(".t-bar i").style.setProperty("--v", pct + "%");
        li.querySelector(".t-pct").textContent = pct + "%";
      });
    }

    function setView(view, opts) {
      opts = opts || {};
      var claimed = view === "claimed";
      if (scanning && !opts.force) return;
      deck.dataset.view = claimed ? "claimed" : "audited";
      viewBtns.forEach(function (b) {
        var on = b.getAttribute("data-view-btn") === deck.dataset.view;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      if (claimed) {
        elScore.textContent = "100";
        elScoreLabel.textContent = "Agent-reported progress";
        elDelta.innerHTML = '<span class="tri">●</span> What the agents claimed — not yet checked';
        elDone.textContent = "4";
        elDoneLabel.textContent = "of 4 tasks claimed done";
        elOver.textContent = "—";
        elOverStat.classList.add("is-zero");
        if (elOverLabel) elOverLabel.textContent = "not yet audited";
        elBarClaimed.style.setProperty("--v", "100%");
        elClaimedPct.textContent = "100%";
        elBarAudited.style.setProperty("--v", "0%");
        elAuditedPct.textContent = "—";
        elFootnote.textContent = FOOTNOTE_CLAIMED;
        elBadge.textContent = "Unverified";
        elCaption.textContent = CAPTION_CLAIMED;
      } else {
        elScore.textContent = "58.8";
        elScoreLabel.textContent = "Honest progress";
        elDelta.innerHTML = '<span class="tri">▼</span> −41.2 pts vs claimed 100%';
        elDone.textContent = "1";
        elDoneLabel.textContent = "of 4 tasks really done";
        elOver.textContent = "3";
        elOverStat.classList.remove("is-zero");
        if (elOverLabel) elOverLabel.textContent = "over-claimed";
        elBarClaimed.style.setProperty("--v", "100%");
        elClaimedPct.textContent = "100%";
        elBarAudited.style.setProperty("--v", "58.8%");
        elAuditedPct.textContent = "58.8%";
        elFootnote.textContent = FOOTNOTE_AUDITED;
        elBadge.textContent = "Fresh";
        elCaption.textContent = CAPTION_AUDITED;
      }
      renderTasks(claimed);
    }

    viewBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (scanning) return;
        setView(btn.getAttribute("data-view-btn"));
      });
    });

    var scanTimer = null;
    function startAudit() {
      if (scanning) return;
      scanning = true;
      deck.classList.add("is-scanning");
      viewBtns.forEach(function (b) { b.disabled = true; });
      elRun.disabled = true;
      setView("claimed", { force: true });
      elBadge.textContent = "Auditing";
      elRunLabel.textContent = "Inspecting reality…";
      var steps = [
        "Reading repository files and diffs…",
        "Running the test suite…",
        "Checking every acceptance criterion…",
        "Recomputing honest per-task scores…"
      ];
      var i = 0;
      elCaption.textContent = steps[0];
      announce("Audit started. Inspecting repository files, tests and acceptance criteria.");
      var delay = reduceMotion ? 120 : 620;
      scanTimer = window.setInterval(function () {
        i += 1;
        if (i < steps.length) {
          elCaption.textContent = steps[i];
          return;
        }
        window.clearInterval(scanTimer);
        scanTimer = null;
        scanning = false;
        deck.classList.remove("is-scanning");
        viewBtns.forEach(function (b) { b.disabled = false; });
        elRun.disabled = false;
        elRunLabel.textContent = "Re-run audit";
        setView("audited", { force: true });
        announce("Audit complete. Audited progress is 58.8 percent versus 100 percent claimed. Three tasks are over-claimed.");
      }, delay);
    }
    if (elRun) elRun.addEventListener("click", startAudit);

    // Static initial state is the audited view; sync ARIA + tones.
    setView("audited", { force: true });
  }

  /* ------------------------------------------------------------------ *
   * Approval card demo
   * ------------------------------------------------------------------ */
  var apprCard = $("#approvalCard");
  if (apprCard) {
    var apprActions = $(".appr-actions", apprCard);
    var apprDone = $(".appr-done", apprCard);
    var apprResult = $("#approvalResult");
    var apprTick = $(".appr-tick", apprCard);
    var apprToast = $("#approvalToast");
    var apprReset = $("#approvalReset");
    var apprToastTimer = null;

    $$("[data-approval]", apprCard).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var approved = btn.getAttribute("data-approval") === "approve";
        apprCard.setAttribute("data-state", approved ? "approved" : "denied");
        apprActions.hidden = true;
        apprDone.hidden = false;
        apprTick.textContent = approved ? "✓" : "✕";
        apprResult.textContent = approved
          ? "Approved — the waiting agent resumed instantly."
          : "Denied — the agent was told and can adjust its plan.";
        apprToast.textContent = approved
          ? "Decision sent to TaskFlow · activity updated · agent continued"
          : "Denial sent to TaskFlow · the agent can pick another route";
        announce(apprResult.textContent);
        apprCard.classList.remove("is-pop");
        void apprCard.offsetWidth;
        apprCard.classList.add("is-pop");
      });
    });
    if (apprReset) {
      apprReset.addEventListener("click", function () {
        window.clearTimeout(apprToastTimer);
        apprCard.setAttribute("data-state", "pending");
        apprCard.classList.remove("is-pop");
        apprActions.hidden = false;
        apprDone.hidden = true;
        apprToast.textContent = "";
        var first = $("[data-approval]", apprCard);
        if (first) first.focus();
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Tour tabs
   * ------------------------------------------------------------------ */
  var tourTabs = $$('[role="tab"][data-tour]');
  var tourImgs = $$("[data-tour-img]");
  var tourPanel = $("#tourPanel");
  var tourUrl = $("#tourUrl");
  var tourCaption = $("#tourCaption");
  var TOUR = {
    overview: {
      url: "Overview · Command Center",
      caption: "Overview — weighted progress, delivery trend, live agents and the workspace honest-audit strip in one pulse."
    },
    audit: {
      url: "TaskFlow · Honest AI audit",
      caption: "Honest AI audit — 41.5% audited against 52.9% claimed, 3 over-claimed tasks, with per-task findings and the evidence the auditor checked."
    },
    team: {
      url: "TaskFlow · Team & swarm",
      caption: "Team & swarm — a coordinator, a nested sub-agent, the ready task pool and a goal composer with checklist, priority and target date."
    },
    agents: {
      url: "Agents · Live sessions",
      caption: "Agents — heartbeats, rate limits with reset countdowns and sub-agents nested under their parents."
    },
    progresses: {
      url: "Progresses · Weighted bars",
      caption: "Progresses — every project and goal split into verified, claimed-only and remaining work, weighted by task size."
    },
    connect: {
      url: "Connect agents · 83 harnesses",
      caption: "Connect agents — pick your harness, copy the stdio or HTTP snippet, and paste the one-paste setup prompt."
    }
  };
  function selectTour(name, focusTab) {
    if (!TOUR[name]) return;
    tourTabs.forEach(function (tab) {
      var on = tab.getAttribute("data-tour") === name;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
      if (on) {
        if (tourPanel) tourPanel.setAttribute("aria-labelledby", tab.id);
        if (focusTab) tab.focus();
      }
    });
    tourImgs.forEach(function (img) {
      img.classList.toggle("is-active", img.getAttribute("data-tour-img") === name);
    });
    var data = TOUR[name];
    if (tourUrl) tourUrl.textContent = data.url;
    if (tourCaption) tourCaption.textContent = data.caption;
  }
  tourTabs.forEach(function (tab, idx) {
    tab.addEventListener("click", function () { selectTour(tab.getAttribute("data-tour")); });
    tab.addEventListener("keydown", function (e) {
      var next = null;
      if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (idx + 1) % tourTabs.length;
      else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (idx - 1 + tourTabs.length) % tourTabs.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = tourTabs.length - 1;
      if (next !== null) {
        e.preventDefault();
        selectTour(tourTabs[next].getAttribute("data-tour"), true);
      }
    });
  });

  /* ------------------------------------------------------------------ *
   * Tools explorer (category + search)
   * ------------------------------------------------------------------ */
  var toolItems = $$("[data-tool]");
  var toolCats = $$("[data-cat]");
  var toolSearch = $("#toolSearch");
  var toolsCount = $("#toolsCount");
  var toolsEmpty = $("#toolsEmpty");
  var toolsEmptyQuery = $("#toolsEmptyQuery");
  var toolsClear = $("#toolsClear");
  var toolState = { cat: "all", q: "" };

  function applyToolFilter() {
    var q = toolState.q.trim().toLowerCase();
    var shown = 0;
    toolItems.forEach(function (item) {
      var inCat = toolState.cat === "all" || item.getAttribute("data-cat") === toolState.cat;
      var text = (item.textContent || "").toLowerCase();
      var match = inCat && (!q || text.indexOf(q) !== -1);
      item.hidden = !match;
      if (match) shown += 1;
    });
    if (toolsCount) {
      toolsCount.textContent = "Showing " + shown + " of " + toolItems.length + " tools" + (q ? ' matching "' + toolState.q.trim() + '"' : "");
    }
    if (toolsEmpty) {
      toolsEmpty.hidden = shown !== 0;
      if (toolsEmptyQuery) toolsEmptyQuery.textContent = toolState.q.trim() || toolState.cat;
    }
  }
  toolCats.forEach(function (btn) {
    btn.addEventListener("click", function () {
      if (!btn.hasAttribute("data-cat")) return;
      var cat = btn.getAttribute("data-cat");
      if (cat === undefined) return;
      toolState.cat = cat;
      toolCats.forEach(function (b) {
        if (!b.hasAttribute("data-cat") || b.classList.contains("tool-cat") === false) return;
        var on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      applyToolFilter();
    });
  });
  if (toolSearch) {
    toolSearch.addEventListener("input", function () {
      toolState.q = toolSearch.value || "";
      applyToolFilter();
    });
    toolSearch.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        toolSearch.value = "";
        toolState.q = "";
        applyToolFilter();
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "textarea" || tag === "select" || (t && t.isContentEditable)) return;
      if (!toolSearch.offsetParent) return; // not visible
      var rect = toolSearch.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        // Only hijack "/" when the tools section is roughly in view.
        var toolsSection = document.getElementById("tools");
        if (!toolsSection) return;
        var sr = toolsSection.getBoundingClientRect();
        if (sr.top > window.innerHeight || sr.bottom < 0) return;
      }
      e.preventDefault();
      toolSearch.focus();
      toolSearch.select();
    });
  }
  if (toolsClear) {
    toolsClear.addEventListener("click", function () {
      toolState.cat = "all";
      toolState.q = "";
      if (toolSearch) toolSearch.value = "";
      toolCats.forEach(function (b) {
        if (!b.classList.contains("tool-cat")) return;
        var on = b.getAttribute("data-cat") === "all";
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      applyToolFilter();
    });
  }
  applyToolFilter();

  /* ------------------------------------------------------------------ *
   * FAQ — one open at a time
   * ------------------------------------------------------------------ */
  var faqItems = $$(".faq-list details");
  faqItems.forEach(function (d) {
    d.addEventListener("toggle", function () {
      if (!d.open) return;
      faqItems.forEach(function (other) {
        if (other !== d && other.open) other.open = false;
      });
    });
  });

  /* ------------------------------------------------------------------ *
   * Footer year (stays accurate if the page is reused)
   * ------------------------------------------------------------------ */
  // (static text © 2026; nothing to do)
})();
