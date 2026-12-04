// Runs before the Studio's own script. It loads this user's saved work from the server
// into the browser slots the Studio already reads, sends every Studio save back to the
// server, and clears those slots when the page closes so nothing stays on the device.
(function () {
  "use strict";
  var B = window.__STUDIO_BOOT__; delete window.__STUDIO_BOOT__;
  var LS = window.localStorage, proto = Storage.prototype;
  var rawSet = proto.setItem, rawRemove = proto.removeItem;
  var keys = B.keys, pending = {}, timer = null, failing = false, statusEl = null;

  // 1. Start clean, then load this user's saved work.
  keys.forEach(function (k) { rawRemove.call(LS, k); });
  Object.keys(B.saved).forEach(function (k) { if (keys.indexOf(k) >= 0) rawSet.call(LS, k, B.saved[k]); });

  // 2. Every time the Studio saves, queue the same value for the server.
  proto.setItem = function (k, v) {
    rawSet.call(this, k, v);
    if (this === LS && keys.indexOf(k) >= 0) queue(k, String(v));
  };
  proto.removeItem = function (k) {
    rawRemove.call(this, k);
    if (this === LS && keys.indexOf(k) >= 0) queue(k, null);
  };
  function queue(k, v) { pending[k] = v; status("Saving…"); clearTimeout(timer); timer = setTimeout(flush, 700); }
  function flush(keepalive) {
    var ks = Object.keys(pending);
    if (!ks.length) return Promise.resolve();
    return Promise.all(ks.map(function (k) {
      var v = pending[k]; delete pending[k];
      return fetch("/api/state", {
        method: "PUT", credentials: "same-origin", keepalive: !!keepalive,
        headers: { "Content-Type": "application/json", "X-CSRF": B.csrf },
        body: JSON.stringify({ key: k, value: v })
      }).then(function (r) {
        if (r.status === 401 || r.status === 403) { failing = "signed_out"; throw 0; }
        if (!r.ok) throw 0;
      }).catch(function () { if (!(k in pending)) pending[k] = v; if (!failing) failing = "error"; throw 0; });
    })).then(function () { failing = false; status("All changes saved"); },
      function () {
        if (failing === "signed_out") status("Not saved: you were signed out. Sign in again to keep working.", true);
        else { status("Not saved yet, retrying…", true); clearTimeout(timer); timer = setTimeout(flush, 5000); }
      });
  }

  // 3. When the page closes, send anything left and clear the browser slots.
  window.addEventListener("pagehide", function () {
    flush(true);
    if (!Object.keys(pending).length) keys.forEach(function (k) { rawRemove.call(LS, k); });
  });

  // 4. Sign out the screen after the same idle time the server uses.
  var last = Date.now();
  ["pointerdown", "keydown", "touchstart"].forEach(function (e) { addEventListener(e, function () { last = Date.now(); }, { passive: true }); });
  setInterval(function () {
    if (Date.now() - last > B.idleMin * 60000 && !Object.keys(pending).length) {
      keys.forEach(function (k) { rawRemove.call(LS, k); });
      location.href = "/login";
    }
  }, 30000);

  // 5. A slim account bar above the Studio.
  function status(t, bad) { if (statusEl) { statusEl.textContent = t; statusEl.style.color = bad ? "#a3261a" : "#4a5662"; } }
  document.addEventListener("DOMContentLoaded", function () {
    var bar = document.createElement("div");
    bar.setAttribute("role", "region"); bar.setAttribute("aria-label", "Account");
    bar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;justify-content:flex-end;padding:6px 14px;font:13px/1.3 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;background:#eef1f4;border-bottom:1px solid #d9dee4;color:#1d2733";
    var who = document.createElement("span"); who.textContent = "Signed in as " + B.user;
    statusEl = document.createElement("span"); statusEl.setAttribute("aria-live", "polite"); status("All changes saved");
    var pw = document.createElement("a"); pw.href = "/password"; pw.textContent = "Change password"; pw.style.color = "#0b5a3a";
    var out = document.createElement("form"); out.method = "post"; out.action = "/logout"; out.style.margin = "0";
    var c = document.createElement("input"); c.type = "hidden"; c.name = "csrf"; c.value = B.csrf;
    var btn = document.createElement("button"); btn.type = "submit"; btn.textContent = "Sign out";
    btn.style.cssText = "font:inherit;padding:3px 10px;border:1px solid #b8c1cb;border-radius:5px;background:#fff;cursor:pointer";
    out.appendChild(c); out.appendChild(btn);
    out.addEventListener("submit", function (e) {
      e.preventDefault();
      flush().finally(function () { keys.forEach(function (k) { rawRemove.call(LS, k); }); HTMLFormElement.prototype.submit.call(out); });
    });
    bar.appendChild(who); bar.appendChild(statusEl);
    // 6. Test organizations from public filings, added to this user's client list on request.
    if (B.testOrgs > 0) {
      var tb = document.createElement("button"); tb.type = "button";
      tb.textContent = "Load test organizations (" + B.testOrgs + ")";
      tb.title = "Adds " + B.testOrgs + " TEST cases built from public filings to your client list. Clients you already have are not changed.";
      tb.style.cssText = "font:inherit;padding:3px 10px;border:1px solid #b8c1cb;border-radius:5px;background:#fff;cursor:pointer";
      tb.addEventListener("click", function () {
        // The Studio declares IAM with const, so it is a global name but not a window property.
        var I = typeof IAM !== "undefined" ? IAM : null;
        if (!I || !I.putClient || !I.clientList) { tmsg.textContent = "The Studio hasn't finished loading. Try again in a moment."; return; }
        tb.disabled = true; tmsg.textContent = "Loading test organizations…";
        fetch("/api/testorgs", { credentials: "same-origin" }).then(function (r) {
          if (!r.ok) throw 0; return r.json();
        }).then(function (list) {
          var have = {}; I.clientList().forEach(function (c) { have[c[0]] = 1; });
          var added = 0, kept = 0;
          list.forEach(function (j) {
            if (have[j.key]) { kept++; return; }
            I.putClient(j.key, j.data);
            // Linked records (captive, foundation) travel with the client under their own keys.
            if (j.linked) Object.keys(j.linked).forEach(function (x) { if (!have[x]) { I.putClient(x, j.linked[x]); have[x] = 1; } });
            if (j.prop && I.propSet) I.propSet(j.key, j.prop);
            added++;
          });
          tmsg.textContent = ("Added " + added + " test organization" + (added === 1 ? "" : "s") + (kept ? " (" + kept + " already in your list)" : "") + ". Open them from the client list.");
          tmsg.style.color = "#0b5a3a";
          if (location.hash !== "#clients") location.hash = "clients";
        }).catch(function () { tmsg.textContent = "Couldn't load the test organizations. Check your connection and try again."; tmsg.style.color = "#a3261a"; })
          .finally(function () { tb.disabled = false; });
      });
      var tmsg = document.createElement("span"); tmsg.setAttribute("aria-live", "polite");
      bar.appendChild(tb); bar.appendChild(tmsg);
    }
    bar.appendChild(pw);
    if (B.admin) { var ad = document.createElement("a"); ad.href = "/admin"; ad.textContent = "Manage users"; ad.style.color = "#0b5a3a"; bar.appendChild(ad); }
    bar.appendChild(out);
    document.body.insertBefore(bar, document.body.firstChild);
  });
})();
