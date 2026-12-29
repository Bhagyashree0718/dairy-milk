"use strict";
const $ = s => document.querySelector(s);
const SHIFT = {M: "Morning", E: "Evening"};
let session = null, me = null;
try { session = JSON.parse(sessionStorage.getItem("s")); } catch (_) {}

/* Build elements. Data only ever goes in as text, never as HTML. */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) el[k] = v;
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false));
  return el;
}

/* ---------- Supabase ---------- */
function keep(s) {
  session = s;
  try { s ? sessionStorage.setItem("s", JSON.stringify(s)) : sessionStorage.removeItem("s"); } catch (_) {}
}
async function http(path, body, token) {
  const headers = {apikey: CONFIG.key, "Content-Type": "application/json"};
  if (token) headers.Authorization = "Bearer " + token;
  let res;
  try {
    res = await fetch(CONFIG.url + path, {method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body)});
  } catch (_) { throw new Error("No connection. Nothing was confirmed. Check the list before entering again."); }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error((data && (data.message || data.msg || data.error_description)) || "Request failed (" + res.status + ")");
  return data;
}
async function token() {
  if (session && Date.now() > session.until) {
    try { useTokens(await http("/auth/v1/token?grant_type=refresh_token", {refresh_token: session.refresh})); }
    catch (e) { keep(null); location.reload(); throw e; }
  }
  return session.access;
}
function useTokens(d) {
  keep({access: d.access_token, refresh: d.refresh_token, uid: d.user.id, until: Date.now() + (d.expires_in - 60) * 1000});
}
const rpc = async (fn, args) => http("/rest/v1/rpc/" + fn, args || {}, await token());
const get = async (table, query) => http("/rest/v1/" + table + "?select=*" + (query ? "&" + query : ""), null, await token());

/* ---------- formats and parsing ---------- */
const rs = p => "₹" + Math.floor(p / 100).toLocaleString("en-IN") + "." + String(p % 100).padStart(2, "0");
const L = ml => (ml / 1000).toFixed(2);
const F = x => (x / 10).toFixed(1);
const when = t => new Date(t).toLocaleString("en-IN", {timeZone: "Asia/Kolkata"});
const today = () => new Date().toLocaleDateString("en-CA", {timeZone: "Asia/Kolkata"});
function fixed(text, places, label) {
  const m = new RegExp("^(\\d{1,7})(?:\\.(\\d{1," + places + "}))?$").exec(String(text).trim());
  if (!m) throw new Error(label + ": enter a number with at most " + places + " decimal(s).");
  return Number(m[1]) * 10 ** places + Number((m[2] || "").padEnd(places, "0"));
}

/* ---------- small UI parts ---------- */
function say(msg, bad) {
  document.querySelectorAll("main > .flash").forEach(e => e.remove());
  $("main").prepend(h("p", {class: "flash " + (bad ? "bad" : "ok"), role: "alert"}, msg));
  window.scrollTo(0, 0);
}
const field = (label, name, attrs) => h("label", {}, label, h("input", {name, autocomplete: "off", ...attrs}));
const pick = (label, name, options) => h("label", {}, label, h("select", {name}, options.map(([v, t]) => h("option", {value: v}, t))));
function form(cls, onsubmit, ...kids) {
  const f = h("form", {class: cls}, ...kids);
  f.onsubmit = async ev => {
    ev.preventDefault();
    const buttons = f.querySelectorAll("button");
    buttons.forEach(b => b.disabled = true);   // no double submits
    try { await onsubmit(Object.fromEntries(new FormData(f))); }
    catch (e) { say(e.message, true); }
    finally { buttons.forEach(b => b.disabled = false); }
  };
  return f;
}
function table(heads, rows, empty) {
  return h("div", {class: "scroll"}, h("table", {},
    h("tr", {}, heads.map(x => h("th", {}, x))),
    rows.length ? rows : h("tr", {}, h("td", {colspan: heads.length}, empty))));
}
const tr = (cells, cls) => h("tr", {class: cls}, cells.map(c => h("td", {}, c)));
const admin = () => me.role === "admin";
const farmerMap = async () => new Map((await get("farmers", "order=code")).map(f => [f.id, f]));
const who = f => f ? f.code + " " + f.name : "?";

/* ---------- pages ---------- */
const pages = {
  async home() {
    const day = today();
    const es = (await get("entries", "day=eq." + day)).filter(e => !e.voided_at);
    const unpaid = (await get("bills", "paid_at=is.null&cancelled_at=is.null"));
    const sum = (a, k) => a.reduce((t, x) => t + x[k], 0);
    return [h("h1", {}, "Today, " + day), h("div", {class: "grid"},
      Object.entries(SHIFT).map(([k, name]) => {
        const s = es.filter(e => e.shift === k);
        return h("a", {class: "card shift " + k, href: "#entry/" + k}, h("h2", {}, name),
          h("p", {class: "big"}, L(sum(s, "ml")) + " L"), h("p", {}, s.length + " farmers · " + rs(sum(s, "amount_paise"))));
      }),
      h("a", {class: "card", href: "#bills"}, h("h2", {}, "Unpaid bills"),
        h("p", {class: "big"}, rs(sum(unpaid, "total_paise"))), h("p", {}, unpaid.length + " bill(s)")))];
  },

  async entry(shiftArg, dayArg) {
    const shift = SHIFT[shiftArg] ? shiftArg : (new Date().getHours() < 14 ? "M" : "E");
    const day = dayArg || today();
    const farmers = await farmerMap();
    const rows = await get("entries", "day=eq." + day + "&shift=eq." + shift + "&order=id.desc");
    const box = h("div", {});
    const ask = () => {
      const f = form("card row entry", async d => {
        const args = {p_code: d.code, p_day: d.day, p_shift: shift,
          p_ml: fixed(d.litres, 2, "Litres") * 10, p_fat: fixed(d.fat, 1, "Fat %")};
        const q = await rpc("quote", args);
        const confirm = form("card confirm", async () => {
          const id = await rpc("save_entry", {...args, p_rate: q.rate, p_amount: q.amount});
          location.hash = "slip/" + id;
        }, h("h2", {}, "Read this aloud to the farmer"), h("p", {}, q.code + " " + q.name + " (" + q.milk_type + ")"),
          h("p", {}, L(args.p_ml) + " L · fat " + F(args.p_fat) + " · " + rs(q.rate) + " per L"),
          h("p", {class: "big"}, rs(q.amount)), h("button", {}, "Farmer agrees: save"),
          h("button", {type: "button", class: "quiet", onclick: ask}, "Wrong, start again"));
        box.replaceChildren(confirm);
      }, field("Date", "day", {type: "date", value: day, required: true, readonly: !admin()}),
        field("Farmer code", "code", {list: "roster", required: true}),
        field("Litres", "litres", {inputmode: "decimal", required: true}),
        field("Fat %", "fat", {inputmode: "decimal", required: true}), h("button", {}, "Show amount"),
        h("datalist", {id: "roster"}, [...farmers.values()].filter(x => x.active).map(x => h("option", {value: x.code}, x.name))));
      box.replaceChildren(f);
    };
    ask();
    return [h("h1", {}, SHIFT[shift] + " milk, " + day),
      h("p", {class: "tabs"}, Object.entries(SHIFT).map(([k, n]) => h("a", {href: "#entry/" + k, "aria-current": k === shift && "page"}, n))),
      box,
      table(["Farmer", "Litres", "Fat", "Rate", "Amount", ""], rows.map(e => tr([
        who(farmers.get(e.farmer_id)) + (e.voided_at ? " (VOID: " + e.void_reason + ")" : ""),
        L(e.ml), F(e.fat_x10), rs(e.rate_paise), rs(e.amount_paise),
        e.voided_at ? "" : [h("a", {href: "#slip/" + e.id}, "Slip"), admin() && !e.bill_id && h("details", {}, h("summary", {}, "Void"),
          form("", async d => { await rpc("void_entry", {p_id: e.id, p_reason: d.reason}); await show(); },
            h("input", {name: "reason", placeholder: "Reason", required: true}), h("button", {class: "danger"}, "Void entry")))]
      ], e.voided_at && "void")), "No entries for this shift yet.")];
  },

  async slip(id) {
    const [e] = await get("entries", "id=eq." + Number(id));
    if (!e) throw new Error("No such slip.");
    const farmers = await farmerMap();
    const pairs = [["Farmer", who(farmers.get(e.farmer_id))], ["Date and shift", e.day + " " + SHIFT[e.shift]],
      ["Litres", L(e.ml)], ["Fat %", F(e.fat_x10)], ["Rate per litre", rs(e.rate_paise)],
      ["Amount", rs(e.amount_paise)], ["Saved at", when(e.created_at)]];
    return [h("div", {class: "card slip"}, h("h1", {}, "Milk slip #" + e.id),
      e.voided_at && h("p", {class: "flash bad"}, "VOID: " + e.void_reason),
      h("dl", {}, pairs.map(([a, b]) => [h("dt", {}, a), h("dd", {}, b)]))),
      h("p", {class: "noprint"}, h("button", {onclick: () => print()}, "Print"), " ",
        h("a", {href: "#entry/" + e.shift}, "Next farmer"))];
  },

  async farmers() {
    const rows = await get("farmers", "order=code");
    return [h("h1", {}, "Farmers"), form("card row", async d => {
        await rpc("add_farmer", {p_code: d.code, p_name: d.name, p_phone: d.phone, p_village: d.village, p_milk: d.milk});
        await show(); say("Farmer registered.");
      }, field("Code", "code", {required: true, maxlength: 10}), field("Name", "name", {required: true, maxlength: 60}),
      field("Phone", "phone", {inputmode: "numeric", maxlength: 10}), field("Village", "village", {maxlength: 60}),
      pick("Milk", "milk", [["cow", "Cow"], ["buffalo", "Buffalo"]]), h("button", {}, "Register farmer")),
      table(["Code", "Name", "Village", "Phone", "Milk", ""], rows.map(f => tr([f.code, f.name, f.village, f.phone, f.milk_type,
        admin() && form("", async () => { await rpc("set_farmer_active", {p_id: f.id, p_active: !f.active}); await show(); },
          h("button", {class: "quiet"}, f.active ? "Deactivate" : "Reactivate"))], !f.active && "void")), "No farmers yet.")];
  },

  async rates(id) {
    const charts = await get("charts", "order=effective_from.desc,id.desc");
    if (id) {
      const c = charts.find(x => x.id === Number(id));
      const rows = await get("rates", "chart_id=eq." + Number(id) + "&order=fat_x10");
      return [h("h1", {}, (c ? c.milk_type : "") + " chart from " + (c ? c.effective_from : "")),
        table(["Fat %", "Rate per litre"], rows.map(r => tr([F(r.fat_x10), rs(r.rate_paise)])), "Empty.")];
    }
    const publish = admin() && form("card stack", async d => {
      const out = new Map();
      if (d.lines.trim()) {
        d.lines.trim().split("\n").forEach((line, i) => {
          if (!line.trim()) return;
          const p = line.trim().split(/[,\s]+/);
          if (p.length !== 2) throw new Error("Line " + (i + 1) + ": use fat,rate");
          const k = fixed(p[0], 1, "Line " + (i + 1) + " fat");
          if (out.has(k)) throw new Error("Line " + (i + 1) + ": fat appears twice.");
          out.set(k, fixed(p[1], 2, "Line " + (i + 1) + " rate"));
        });
      } else {
        const lo = fixed(d.lo, 1, "Lowest fat"), hi = fixed(d.hi, 1, "Highest fat");
        const base = fixed(d.base, 2, "Rate"), step = fixed(d.step, 2, "Step");
        if (lo < 20 || hi > 120 || lo > hi) throw new Error("Fat range must be within 2.0 to 12.0.");
        for (let k = lo; k <= hi; k++) out.set(k, base + (k - lo) * step);
      }
      await rpc("publish_chart", {p_milk: d.milk, p_from: d.from, p_rates: [...out]});
      await show(); say("Rate chart published.");
    }, h("div", {class: "row"}, pick("Milk", "milk", [["cow", "Cow"], ["buffalo", "Buffalo"]]),
        field("Starts on", "from", {type: "date", value: today(), min: today(), required: true})),
      h("div", {class: "row"}, field("Lowest fat", "lo", {placeholder: "3.0"}), field("Highest fat", "hi", {placeholder: "6.0"}),
        field("₹/L at lowest fat", "base", {placeholder: "30.00"}), field("₹ added per 0.1 fat", "step", {placeholder: "0.40"})),
      h("label", {}, "Or paste the printed chart, one fat,rate per line", h("textarea", {name: "lines", rows: 5})),
      h("button", {}, "Publish chart"));
    return [h("h1", {}, "Rate charts"), publish,
      table(["Milk", "Starts on", ""], charts.map(c => tr([c.milk_type, c.effective_from, h("a", {href: "#rates/" + c.id}, "View")])),
        "No charts. Milk entry is blocked until you publish one.")];
  },

  async bills() {
    const farmers = await farmerMap();
    const rows = await get("bills", "order=id.desc&limit=500");
    const start = new Date(Date.parse(today()) - 9 * 864e5).toISOString().slice(0, 10);
    return [h("h1", {}, "Dairy bills"), admin() && form("card row", async d => {
        const n = await rpc("generate_bills", {p_from: d.from, p_to: d.to, p_code: d.code});
        await show(); say(n ? n + " bill(s) generated." : "No unbilled entries in that range.", !n);
      }, field("From", "from", {type: "date", value: start, required: true}),
      field("To", "to", {type: "date", value: today(), max: today(), required: true}),
      field("Farmer code (blank = all)", "code"), h("button", {}, "Generate bills")),
      table(["Bill", "Farmer", "Period", "Litres", "Amount", "Status"], rows.map(b => tr([
        h("a", {href: "#bill/" + b.id}, "#" + b.id), who(farmers.get(b.farmer_id)), b.from_date + " to " + b.to_date,
        L(b.total_ml), rs(b.total_paise), b.cancelled_at ? "Cancelled" : b.paid_at ? "Paid" : "Unpaid"
      ], b.cancelled_at && "void")), "No bills yet.")];
  },

  async bill(id) {
    const [b] = await get("bills", "id=eq." + Number(id));
    if (!b) throw new Error("No such bill.");
    const f = (await farmerMap()).get(b.farmer_id);
    const rows = await get("entries", "bill_id=eq." + b.id + "&order=day,shift.desc");
    const head = [h("h1", {}, "Milk bill #" + b.id), h("p", {}, h("strong", {}, who(f)), " · " + b.from_date + " to " + b.to_date)];
    if (b.cancelled_at) return [...head, h("p", {class: "flash bad"}, "CANCELLED: " + b.cancel_reason + ". Total was " + rs(b.total_paise) + ". Do not pay.")];
    const total = tr(["Total", "", L(b.total_ml), "", "", rs(b.total_paise)], "total");
    const actions = b.paid_at ? h("p", {class: "flash ok"}, "Paid by " + b.paid_mode + " on " + when(b.paid_at) + " " + b.paid_ref)
      : admin() && h("div", {class: "noprint"},
        form("card row", async d => { await rpc("pay_bill", {p_id: b.id, p_mode: d.mode, p_ref: d.ref}); await show(); },
          pick("Paid by", "mode", [["cash", "Cash"], ["bank", "Bank"], ["upi", "UPI"]]), field("Reference", "ref"), h("button", {}, "Mark paid")),
        h("details", {}, h("summary", {}, "Cancel this bill"),
          form("row", async d => { await rpc("cancel_bill", {p_id: b.id, p_reason: d.reason}); await show(); },
            field("Reason", "reason", {required: true}), h("button", {class: "danger"}, "Cancel bill"))));
    return [...head, table(["Date", "Shift", "Litres", "Fat", "Rate", "Amount"],
      [...rows.map(e => tr([e.day, SHIFT[e.shift], L(e.ml), F(e.fat_x10), rs(e.rate_paise), rs(e.amount_paise)])), total], ""),
      actions, h("p", {class: "noprint"}, h("button", {onclick: () => print()}, "Print")),
      h("p", {class: "sign"}, "Farmer signature ______________   Dairy signature ______________")];
  },

  async staff() {
    const rows = await get("staff", "order=name");
    return [h("h1", {}, "Staff"), h("p", {}, "First create the login in Supabase (Authentication > Users), then give it a role here."),
      form("card row", async d => {
        await rpc("set_staff", {p_email: d.email, p_name: d.name, p_role: d.role, p_active: d.active === "yes"});
        await show(); say("Access saved.");
      }, field("Email", "email", {type: "email", required: true}), field("Name", "name", {required: true}),
      pick("Role", "role", [["operator", "Operator"], ["admin", "Admin"]]),
      pick("Access", "active", [["yes", "Allowed"], ["no", "Blocked"]]), h("button", {}, "Save access")),
      table(["Name", "Role", "Access"], rows.map(s => tr([s.name, s.role, s.active ? "Allowed" : "Blocked"])), "")];
  },

  async audit() {
    const rows = await get("audit", "order=id.desc&limit=300");
    return [h("h1", {}, "Audit log"), table(["When", "Action", "Detail"], rows.map(a => tr([when(a.at), a.action, a.detail])), "Empty.")];
  }
};

/* ---------- router and login ---------- */
function loginPage() {
  $("header").hidden = true;
  $("main").replaceChildren(h("div", {class: "card narrow"}, h("h1", {}, "Milk Ledger"),
    form("stack", async d => {
      useTokens(await http("/auth/v1/token?grant_type=password", {email: d.email, password: d.password}));
      await start();
    }, field("Email", "email", {type: "email", required: true, autocomplete: "username"}),
      field("Password", "password", {type: "password", required: true, autocomplete: "current-password"}), h("button", {}, "Log in"))));
}

let turn = 0;
async function show() {
  if (!me) return;
  const mine = ++turn;
  let [page, a, b] = location.hash.slice(1).split("/");
  if (!Object.hasOwn(pages, page)) page = "home";
  if (!admin() && (page === "staff" || page === "audit")) page = "home";
  try {
    const parts = await pages[page](a, b);
    if (mine === turn) $("main").replaceChildren(...parts.filter(Boolean));
  } catch (e) { $("main").replaceChildren(); say(e.message, true); }
}

async function start() {
  if (!session) return loginPage();
  try {
    const [row] = await get("staff", "user_id=eq." + session.uid);
    if (!row || !row.active) { keep(null); loginPage(); return say("This login has no access to the dairy.", true); }
    me = row;
  } catch (e) { keep(null); loginPage(); return say(e.message, true); }
  const links = [["entry", "Milk entry"], ["farmers", "Farmers"], ["rates", "Rate chart"], ["bills", "Bills"]];
  if (admin()) links.push(["staff", "Staff"], ["audit", "Audit"]);
  $("nav").replaceChildren(...links.map(([k, t]) => h("a", {href: "#" + k}, t)));
  $("header").hidden = false;
  await show();
}
$("#out").onclick = async () => {
  try { await http("/auth/v1/logout", {}, await token()); } catch (_) {}
  keep(null); location.hash = ""; location.reload();
};
window.onhashchange = show;
start();
