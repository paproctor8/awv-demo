// The deployed server; the local dev server (dev/server.ts) serves the API itself.
const API_BASE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? "" : "https://e66h62z57fmhrb4jjquddqbdzy0grqxf.lambda-url.us-east-2.on.aws";

(function () {
  "use strict";

  var FAST_MS = 3000;
  var SLOW_MS = 10000;

  var STATUS = {
    not_called: "Not called",
    calling: "Calling",
    in_progress: "In progress",
    completed: "Completed",
    partial: "Partial",
    not_verified: "Not verified",
    no_answer: "No answer",
    ended: "Ended",
    stopped_emergency: "Emergency"
  };
  var STATUS_LONG = { not_verified: "Not verified, staff to call", ended: "Ended, staff to follow up", stopped_emergency: "Stopped, emergency" };
  var TIER = { red: "Emergency", yellow: "Same day" };
  var WHO = { agent: "Interviewer", patient: "Patient" };
  var EXAMPLE_CARD = {
    intro: "This call already happened, so you can see what the practice gets: any flags at the top, the note, and the transcript.",
    facts: ["To try a call on your own phone, pick a patient under Patients you can call."]
  };

  var $ = function (id) { return document.getElementById(id); };
  var el = {};
  ["gate", "app", "rows", "conn", "detail", "pt-name", "pt-dob", "pt-appt", "pt-status",
    "flags", "role-label", "role-intro", "role-facts", "callbox", "call-form", "phone", "mode-set",
    "consent", "call-btn", "call-msg", "strip", "strip-status", "timer", "bar", "bar-fill", "saved",
    "note-wrap", "note", "copy", "transcript-wrap", "transcript", "foot", "reset", "reset-msg"
  ].forEach(function (id) { el[id] = $(id); });
  var demoPanel = document.querySelector(".demo");

  var state = {
    code: null,
    queue: null,
    queueKey: "",
    selected: null,
    kase: null,
    caseSeq: 0,
    caseTimer: null,
    fastUntil: 0,
    clockOffset: 0,
    flagsKey: null,
    roleKey: null,
    transcriptKey: null,
    sending: false,
    stopped: false
  };

  /* Access code */

  function readCode() {
    var url = new URL(window.location.href);
    var fromLink = url.searchParams.get("code");
    if (fromLink) {
      try { localStorage.setItem("awv_code", fromLink); } catch (e) { /* private mode */ }
      url.searchParams.delete("code");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
      return fromLink;
    }
    try { return localStorage.getItem("awv_code"); } catch (e) { return null; }
  }

  function remember(key, value) {
    try { sessionStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }
  function recall(key) {
    try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; }
  }

  function showGate(message) {
    state.stopped = true;
    clearTimeout(state.caseTimer);
    el.app.hidden = true;
    el.gate.textContent = message;
    el.gate.hidden = false;
  }

  /* Server */

  function api(path, body) {
    var opts = { method: body ? "POST" : "GET", headers: { "x-access-code": state.code }, cache: "no-store" };
    if (body) {
      opts.headers["content-type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return fetch(API_BASE + path, opts).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.ok) return data || {};
        var err = new Error((data && data.message) || "Something went wrong. Please try again.");
        err.code = (data && data.error) || "server";
        throw err;
      });
    }, function () {
      var err = new Error("Could not reach the server. Please try again.");
      err.code = "network";
      throw err;
    });
  }

  function isGateError(err) {
    if (err.code === "bad_code" || err.code === "locked_out") {
      showGate(err.message);
      return true;
    }
    return false;
  }

  /* Small helpers */

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function setText(target, text) {
    if (target.textContent !== text) target.textContent = text;
  }

  function clockTime(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function tenDigits(raw) {
    var d = String(raw).replace(/\D/g, "");
    if (d.length === 11 && d.charAt(0) === "1") d = d.slice(1);
    return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : null;
  }

  function prettyPhone(d) {
    return "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6);
  }

  function isLive(c) {
    return !!c && (c.status === "calling" || c.status === "in_progress" || !!(c.call && c.call.active));
  }

  function canPlaceCall(c) {
    if (isLive(c)) return false;
    return c.status === "not_called" || c.status === "no_answer" || !!c.can_call_back;
  }

  /* Queue */

  function loadQueue() {
    return api("/api/queue").then(function (q) {
      state.queue = q;
      setText(el.conn, "");
      renderQueue();
    }, function (err) {
      if (isGateError(err)) return;
      setText(el.conn, err.code === "network" ? "Connection lost. Retrying." : err.message);
    });
  }

  function queueLoop() {
    if (state.stopped) return;
    var next = function () { setTimeout(queueLoop, FAST_MS); };
    if (document.hidden) return next();
    loadQueue().then(next);
  }

  function renderQueue() {
    var q = state.queue;
    var rows = (q && q.rows) || [];

    if (!state.selected || !rows.some(function (r) { return r.id === state.selected; })) {
      var fromHash = decodeURIComponent(window.location.hash.slice(1));
      var match = rows.filter(function (r) { return r.id === fromHash; })[0] || rows[0];
      if (match) select(match.id, false);
    }

    var key = JSON.stringify(rows) + "|" + state.selected;
    if (key !== state.queueKey) {
      state.queueKey = key;
      var focused = document.activeElement && document.activeElement.dataset
        ? document.activeElement.dataset.row : null;
      el.rows.textContent = "";
      var group = null;
      var grouped = rows.some(function (r) { return r.example; });
      rows.forEach(function (r) {
        var g = r.example ? "example" : "patient";
        if (grouped && g !== group) {
          group = g;
          el.rows.appendChild(node("li", "group", g === "example" ? "Examples, already called" : "Patients you can call"));
        }
        var li = node("li");
        var b = node("button", "row");
        b.type = "button";
        b.dataset.row = r.id;
        if (r.id === state.selected) b.setAttribute("aria-current", "true");
        b.appendChild(node("span", "row-name", r.name));
        var st = node("span", "row-state");
        if (r.flag === "red" || r.flag === "yellow") {
          var dot = node("span", "dot dot-" + r.flag);
          dot.appendChild(node("span", "sr", r.flag === "red" ? "Emergency flag" : "Same day flag"));
          st.appendChild(dot);
        }
        // A finished call with a same-day flag nobody has acknowledged must not read as done.
        var due = r.status === "completed" && r.flag === "yellow";
        st.appendChild(node("span", "chip chip-" + (due ? "partial" : r.status), due ? "Same day" : STATUS[r.status] || r.status));
        b.appendChild(st);
        b.appendChild(node("span", "row-appt", r.appt));
        li.appendChild(b);
        el.rows.appendChild(li);
      });
      if (focused) {
        var again = el.rows.querySelector('[data-row="' + CSS.escape(focused) + '"]');
        if (again) again.focus();
      }
    }

    el.app.hidden = false;
    renderCallControls();
  }

  function select(id, byUser) {
    if (id === state.selected) {
      if (byUser) revealDetail();
      return;
    }
    state.selected = id;
    state.kase = null;
    state.flagsKey = state.roleKey = state.transcriptKey = null;
    state.fastUntil = 0;
    history.replaceState(null, "", "#" + encodeURIComponent(id));
    setText(el["call-msg"], "");
    setText(el["reset-msg"], "");
    el["transcript-wrap"].open = false;
    el.detail.hidden = true;
    if (state.queue) { state.queueKey = ""; renderQueue(); }
    loadCase().then(function () { if (byUser) revealDetail(); });
  }

  function revealDetail() {
    if (window.matchMedia("(max-width: 820px)").matches && !el.detail.hidden) {
      el.detail.scrollIntoView({ behavior: "smooth", block: "start" });
      el.detail.focus({ preventScroll: true });
    }
  }

  /* Case */

  function loadCase() {
    clearTimeout(state.caseTimer);
    if (state.stopped || !state.selected) return Promise.resolve();
    var seq = ++state.caseSeq;
    var id = state.selected;
    return api("/api/cases/" + encodeURIComponent(id)).then(function (c) {
      if (seq !== state.caseSeq) return;
      if (c.now) {
        var t = Date.parse(c.now);
        if (!isNaN(t)) state.clockOffset = t - Date.now();
      }
      state.kase = c;
      renderCase();
    }, function (err) {
      if (seq !== state.caseSeq) return;
      isGateError(err);
    }).then(function () {
      if (seq !== state.caseSeq || state.stopped) return;
      var fast = isLive(state.kase) || Date.now() < state.fastUntil;
      state.caseTimer = setTimeout(function () {
        if (document.hidden) { state.caseTimer = setTimeout(loadCase, FAST_MS); return; }
        loadCase();
      }, fast ? FAST_MS : SLOW_MS);
    });
  }

  function renderCase() {
    var c = state.kase;
    if (!c) return;

    setText(el["pt-name"], c.name || "");
    setText(el["pt-dob"], c.dob || "");
    setText(el["pt-appt"], c.appt || "");
    setText(el["pt-status"], STATUS_LONG[c.status] || STATUS[c.status] || c.status || "");
    el["pt-status"].className = "chip chip-" + c.status;

    renderFlags(c);
    renderRole(c);
    renderCallControls();
    renderStrip();

    var hasNote = typeof c.note === "string" && c.note.length > 0;
    el["note-wrap"].hidden = !hasNote;
    if (hasNote) setText(el.note, c.note);

    renderTranscript(c);

    el.foot.hidden = !!c.example || isLive(c) || (c.status === "not_called" && !c.call);
    el.detail.hidden = false;
  }

  function renderRole(c) {
    var role = c.example ? EXAMPLE_CARD : c.role_card || {};
    var key = JSON.stringify(role);
    if (key === state.roleKey) return;
    state.roleKey = key;
    setText(el["role-label"], c.example ? "Example call" : "Play this patient");
    setText(el["role-intro"], role.intro || "");
    el["role-facts"].textContent = "";
    (role.facts || []).forEach(function (f) {
      el["role-facts"].appendChild(node("li", null, f));
    });
  }

  function renderFlags(c) {
    var flags = c.flags || [];
    var key = JSON.stringify(flags);
    if (key === state.flagsKey) return;
    state.flagsKey = key;

    var active = document.activeElement;
    var focusedFlag = active && active.dataset ? active.dataset.ackName : null;
    var order = { red: 0, yellow: 1 };
    var sorted = flags.slice().sort(function (a, b) { return (order[a.tier] || 0) - (order[b.tier] || 0); });

    el.flags.textContent = "";
    sorted.forEach(function (f) {
      var tier = f.tier === "red" ? "red" : "yellow";
      var art = node("article", "flag flag-" + tier);
      var main = node("div", "flag-main");
      var title = node("p", "flag-title");
      title.appendChild(node("span", "flag-tier", TIER[tier]));
      title.appendChild(node("span", null, f.title || ""));
      main.appendChild(title);
      if (f.words) main.appendChild(node("blockquote", "flag-words", "\u201C" + f.words + "\u201D"));
      if (f.simulated) main.appendChild(node("p", "flag-sim", f.simulated));
      art.appendChild(main);

      if (tier === "yellow") {
        if (f.ack) {
          var when = clockTime(f.ack.at);
          art.appendChild(node("p", "ack-done", "Acknowledged by " + f.ack.by + (when ? ", " + when : "")));
        } else {
          art.appendChild(ackForm(f));
        }
      }
      el.flags.appendChild(art);
    });

    if (focusedFlag) {
      var again = el.flags.querySelector('[data-ack-name="' + CSS.escape(focusedFlag) + '"]');
      if (again) again.focus();
    }
  }

  function ackForm(f) {
    var form = node("form", "ack");
    form.noValidate = true;
    var field = node("div", "field");
    var inputId = "ack-" + f.id;
    var label = node("label", null, "Your name");
    label.htmlFor = inputId;
    var input = node("input");
    input.type = "text";
    input.id = inputId;
    input.autocomplete = "given-name";
    input.maxLength = 40;
    input.dataset.ackName = f.id;
    input.value = recall("awv_name");
    input.addEventListener("input", function () { remember("awv_name", input.value); });
    field.appendChild(label);
    field.appendChild(input);
    var btn = node("button", "btn", "Acknowledge");
    btn.type = "submit";
    var msg = node("p", "msg");
    msg.setAttribute("role", "alert");
    form.appendChild(field);
    form.appendChild(btn);
    form.appendChild(msg);

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var name = input.value.trim();
      if (!name) {
        input.setAttribute("aria-invalid", "true");
        msg.textContent = "Enter your name.";
        input.focus();
        return;
      }
      input.removeAttribute("aria-invalid");
      msg.textContent = "";
      btn.disabled = true;
      api("/api/flags/" + encodeURIComponent(f.id) + "/ack", { name: name }).then(function () {
        loadCase();
        loadQueue();
      }, function (err) {
        btn.disabled = false;
        if (!isGateError(err)) msg.textContent = err.message;
      });
    });
    return form;
  }

  function renderTranscript(c) {
    var turns = Array.isArray(c.transcript) ? c.transcript : null;
    var key = JSON.stringify(turns);
    el["transcript-wrap"].hidden = !turns || !turns.length;
    if (key === state.transcriptKey) return;
    state.transcriptKey = key;
    el.transcript.textContent = "";
    if (!turns || !turns.length) return;
    var box = node("div", "turns");
    turns.forEach(function (t) {
      var row = node("div", "turn turn-" + (t.role === "patient" ? "patient" : "agent"));
      row.appendChild(node("span", "turn-who", WHO[t.role] || "Interviewer"));
      row.appendChild(node("span", null, t.text || ""));
      box.appendChild(row);
    });
    el.transcript.appendChild(box);
  }

  /* Call controls and status strip */

  function renderCallControls() {
    var c = state.kase;
    var q = state.queue;
    if (!c) return;

    var showForm = canPlaceCall(c);
    var callback = showForm && !!c.can_call_back;
    el["call-form"].hidden = !showForm;
    el["mode-set"].hidden = callback;
    setText(el["call-btn"], callback ? "Call back to finish" : "Call my phone");

    var number = (q && q.calling_number) || "";
    setText(el.consent, "Pressing Call means this is your phone and you agree to one automated, recorded demo call from " +
      number + ". Recordings are deleted after 7 days. Answer as the sample patient, not yourself.");

    var paused = !!q && q.demo_enabled === false;
    el["call-btn"].disabled = paused || state.sending || !q;
    var msg = el["call-msg"];
    if (paused) {
      msg.classList.add("calm");
      setText(msg, q.demo_message || q.message || "Calls are paused right now.");
    } else if (msg.classList.contains("calm")) {
      msg.classList.remove("calm");
      setText(msg, "");
    }
  }

  function renderStrip() {
    var c = state.kase;
    if (!c) return;
    var call = c.call;
    var live = isLive(c);
    var onCall = live && !!(call && call.active && call.started_at);
    var ended = !live && call && call.ended_at;

    var status = "";
    if (c.example) {
      status = "";
    } else if (onCall) {
      status = "On the call";
    } else if (live) {
      status = "Calling your phone";
    } else if (ended && call.blocked) {
      status = "Your phone company blocked this call as possible spam";
    } else if (ended) {
      status = "Call ended " + clockTime(call.ended_at);
      if (call.started_at) {
        var secs = Math.max(0, Math.round((Date.parse(call.ended_at) - Date.parse(call.started_at)) / 1000));
        if (!isNaN(secs)) status += secs < 60 ? ", " + secs + " sec" : ", " + Math.round(secs / 60) + " min";
      }
    }

    setText(el["strip-status"], status);
    el.strip.hidden = !status;
    el.strip.classList.toggle("live", live);
    el.timer.hidden = !onCall;

    var showBar = onCall && !!c.progress && c.progress.total > 0;
    el.bar.hidden = !showBar;
    setText(el.saved, showBar ? c.progress.saved + " of " + c.progress.total + " sections saved" : "");
    if (showBar) {
      el["bar-fill"].style.width = Math.min(100, Math.round(100 * c.progress.saved / c.progress.total)) + "%";
    }

    var boxEmpty = el["call-form"].hidden && el.strip.hidden;
    el.callbox.hidden = boxEmpty;
    demoPanel.classList.toggle("solo", boxEmpty);
    tick();
  }

  function tick() {
    var c = state.kase;
    if (!c || el.timer.hidden || !c.call || !c.call.started_at) return;
    var secs = Math.floor((Date.now() + state.clockOffset - Date.parse(c.call.started_at)) / 1000);
    if (isNaN(secs) || secs < 0) secs = 0;
    var m = Math.floor(secs / 60);
    var s = secs % 60;
    setText(el.timer, m + ":" + (s < 10 ? "0" : "") + s);
  }

  /* Actions */

  el.rows.addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-row]");
    if (b) select(b.dataset.row, true);
  });

  el.phone.addEventListener("blur", function () {
    var d = tenDigits(el.phone.value);
    if (d) el.phone.value = prettyPhone(d);
  });

  el.phone.addEventListener("input", function () {
    el.phone.removeAttribute("aria-invalid");
    var msg = el["call-msg"];
    if (!msg.classList.contains("calm")) setText(msg, "");
  });

  el["call-form"].addEventListener("submit", function (ev) {
    ev.preventDefault();
    var c = state.kase;
    var msg = el["call-msg"];
    if (!c || state.sending || el["call-btn"].disabled) return;

    var digits = tenDigits(el.phone.value);
    if (!digits) {
      el.phone.setAttribute("aria-invalid", "true");
      setText(msg, "Enter a 10-digit US phone number.");
      el.phone.focus();
      return;
    }
    remember("awv_phone", digits);

    var mode;
    if (c.can_call_back && c.call && c.call.mode) {
      mode = c.call.mode;
    } else {
      var picked = el["call-form"].querySelector('input[name="mode"]:checked');
      mode = picked ? picked.value : "full";
    }

    state.sending = true;
    setText(msg, "");
    renderCallControls();
    var id = c.id;
    api("/api/cases/" + encodeURIComponent(id) + "/call", { phone: digits, mode: mode }).then(function () {
      state.sending = false;
      state.fastUntil = Date.now() + 30000;
      if (state.selected === id) loadCase();
      loadQueue();
    }, function (err) {
      state.sending = false;
      renderCallControls();
      if (isGateError(err)) return;
      if (state.selected === id) setText(msg, err.message);
      loadQueue();
    });
  });

  el.copy.addEventListener("click", function () {
    var text = el.note.textContent;
    var done = function () {
      el.copy.textContent = "Copied";
      clearTimeout(el.copy._t);
      el.copy._t = setTimeout(function () { el.copy.textContent = "Copy note"; }, 1800);
    };
    var fallback = function () {
      var ta = node("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      el.copy.focus();
      if (ok) done();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  });

  el.reset.addEventListener("click", function () {
    var id = state.selected;
    if (!id) return;
    setText(el["reset-msg"], "");
    el.reset.disabled = true;
    api("/api/cases/" + encodeURIComponent(id) + "/reset", {}).then(function () {
      el.reset.disabled = false;
      el["transcript-wrap"].open = false;
      if (state.selected === id) loadCase();
      loadQueue();
    }, function (err) {
      el.reset.disabled = false;
      if (isGateError(err)) return;
      if (state.selected === id) setText(el["reset-msg"], err.message);
    });
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && !state.stopped) {
      loadQueue();
      loadCase();
    }
  });

  /* Start */

  state.code = readCode();
  if (!state.code) {
    showGate("Open the demo from the link NovaScribe sent you.");
    return;
  }

  var saved = tenDigits(recall("awv_phone"));
  if (saved) el.phone.value = prettyPhone(saved);

  setInterval(tick, 1000);
  queueLoop();
})();
