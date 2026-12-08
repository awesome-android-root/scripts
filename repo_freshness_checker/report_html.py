"""Standalone HTML report generation.

The report is fully self-contained: vanilla CSS/JS, no external scripts,
fonts, stylesheets or images, and it works over ``file://``. All repository
data is rendered by building DOM nodes with ``textContent`` (never via
``innerHTML`` template strings), so even malicious-looking names and error
messages cannot inject markup.
"""

from __future__ import annotations

import html as _html
import json
from datetime import datetime, timezone
from pathlib import Path

from classify import (STATUS_BUCKETS, STATUS_LABEL, age_days, age_str,
                     bucket as bucket_of, summarize)
from constants import VERSION

_CSS = """
:root{--bg:#11111b;--surface:#1a1a26;--raised:#232331;--line:#2f2f40;
 --text:#d7d9e0;--dim:#8b8fa3;--faint:#5f6377;--link:#7aa2f7;
 --active:#7ec98f;--aging:#e0c274;--old:#dd9268;--stale:#e5748a;
 --archived:#8b8fa3;--unknown:#9aa0b5;--warn:#e0c274;--err:#e5748a}
html[data-light="true"]{--bg:#f6f7f9;--surface:#fff;--raised:#f0f1f5;--line:#e2e4ea;
 --text:#1c1e26;--dim:#5b6070;--faint:#8a8fa0;--link:#2f6fd0;
 --active:#1f7a3d;--aging:#8a6a12;--old:#9a5a24;--stale:#a3304a;
 --archived:#5b6070;--unknown:#4a5168;--warn:#8a6a12;--err:#a3304a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);line-height:1.55;
 font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Ubuntu,sans-serif;
 -webkit-font-smoothing:antialiased}
.wrap{max-width:1080px;margin:0 auto;padding:32px 24px 64px}
a{color:var(--link);text-decoration:none}
a:hover{text-decoration:underline}

header{display:flex;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:24px}
h1{font-size:20px;font-weight:650;margin:0;letter-spacing:-.01em}
h2{font-size:15px;font-weight:600;margin:32px 0 12px;letter-spacing:-.005em}
.sub{color:var(--dim);font-size:13px;margin-top:4px}
.spacer{flex:1}

.health{display:inline-flex;align-items:center;gap:8px;padding:7px 14px;
 border-radius:999px;font-size:13px;font-weight:600;background:var(--raised);
 border:1px solid var(--line);white-space:nowrap}
.health b{font-size:15px}

button,.btn{font:inherit;color:var(--text);background:var(--raised);
 border:1px solid var(--line);border-radius:8px;padding:6px 12px;cursor:pointer}
button:hover{background:var(--line)}
input,select{font:inherit;color:var(--text);background:var(--raised);
 border:1px solid var(--line);border-radius:8px;padding:6px 10px}
input:focus,select:focus{outline:2px solid var(--link);outline-offset:-1px}
input::placeholder{color:var(--faint)}

.banner{background:var(--raised);border:1px solid var(--warn);color:var(--warn);
 border-radius:10px;padding:10px 14px;margin-bottom:20px;font-size:13.5px}

.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));
 gap:10px;margin-bottom:24px}
.tile{background:var(--surface);border:1px solid var(--line);
 border-radius:10px;padding:12px 14px}
.tile dt{color:var(--dim);font-size:12px;margin:0 0 2px}
.tile dd{margin:0;font-size:19px;font-weight:650;letter-spacing:-.01em;
 font-variant-numeric:tabular-nums}
.tile .unit{font-size:12px;color:var(--dim);font-weight:400}

.bar{display:flex;height:8px;border-radius:999px;overflow:hidden;
 background:var(--raised);margin:0 0 20px}
.bar i{display:block;height:100%}
.bar .active{background:var(--active)}.bar .aging{background:var(--aging)}
.bar .old{background:var(--old)}.bar .stale{background:var(--stale)}
.bar .archived{background:var(--archived)}.bar .unknown{background:var(--unknown)}

.legend{display:flex;flex-wrap:wrap;gap:6px 16px;color:var(--dim);
 font-size:12.5px;margin-bottom:16px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.dot{width:8px;height:8px;border-radius:50%;flex:none}
.dot.active{background:var(--active)}.dot.aging{background:var(--aging)}
.dot.old{background:var(--old)}.dot.stale{background:var(--stale)}
.dot.archived{background:var(--archived)}.dot.unknown{background:var(--unknown)}

.bar-thead{position:sticky;top:0;z-index:2}
.table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:10px}
table{min-width:640px;width:100%;border-collapse:separate;border-spacing:0;
 background:var(--surface);overflow:hidden}
th{background:var(--raised);text-align:left;font-size:12px;font-weight:600;
 color:var(--dim);text-transform:uppercase;letter-spacing:.04em;padding:9px 12px;
 border-bottom:1px solid var(--line);white-space:nowrap}
th.sortable{cursor:pointer;user-select:none}
th.sortable:hover{color:var(--text)}
th .arrow{color:var(--link);margin-left:4px;opacity:0}
th[aria-sort] .arrow{opacity:1}
td{padding:8px 12px;border-bottom:1px solid var(--line);font-size:14px}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover td{background:var(--raised)}
.r{text-align:right;font-variant-numeric:tabular-nums}
.muted{color:var(--faint)}
.tag{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;
 padding:2px 9px;border-radius:999px;border:1px solid transparent;white-space:nowrap}
.tag.active{color:var(--active);border-color:color-mix(in srgb,var(--active) 35%,transparent)}
.tag.aging{color:var(--aging);border-color:color-mix(in srgb,var(--aging) 35%,transparent)}
.tag.old{color:var(--old);border-color:color-mix(in srgb,var(--old) 35%,transparent)}
.tag.stale{color:var(--stale);border-color:color-mix(in srgb,var(--stale) 35%,transparent)}
.tag.archived{color:var(--archived);border-color:var(--line)}
.tag.unknown{color:var(--unknown);border-color:var(--line)}

.toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.toolbar input[type=search]{flex:1;min-width:180px}
.count{color:var(--dim);font-size:12.5px;margin-left:auto;
 font-variant-numeric:tabular-nums}
.empty{text-align:center;padding:40px;color:var(--faint)}
.err-kind{color:var(--err);font-size:13px}
footer{margin-top:36px;padding-top:14px;border-top:1px solid var(--line);
 color:var(--faint);font-size:12px}
@media(max-width:640px){.wrap{padding:20px 14px 48px}.num,.age{display:none}}
"""

_JS = """
const rows = window.__ROWS__;
let sortKey = 'date', dir = 1;

const $ = id => document.getElementById(id);
const tbody = $('body');

function rowText(r){
  return (r.name + ' ' + r.date + ' ' + r.label + ' ' + (r.error || '')).toLowerCase();
}

function visible(){
  const q = ($('search').value || '').trim().toLowerCase();
  const f = $('filter').value;
  return rows.filter(r =>
    (f === 'all' || r.bucket === f) &&
    (!q || rowText(r).includes(q)));
}

function buildRow(r){
  const tr = document.createElement('tr');

  const num = document.createElement('td');
  num.className = 'num muted';
  num.textContent = r.num;

  const nameTd = document.createElement('td');
  const a = document.createElement('a');
  if (/^https?:\\/\\//i.test(r.url || '')){
    a.href = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  }
  a.textContent = r.name;
  nameTd.appendChild(a);

  const dateTd = document.createElement('td');
  dateTd.className = 'r muted';
  dateTd.textContent = r.date;

  const ageTd = document.createElement('td');
  ageTd.className = 'r age';
  ageTd.textContent = r.age;

  const starsTd = document.createElement('td');
  starsTd.className = 'r muted';
  starsTd.textContent = (r.stars || 0).toLocaleString();

  const statusTd = document.createElement('td');
  const span = document.createElement('span');
  span.className = 'tag ' + r.bucket;
  span.textContent = r.label;
  statusTd.appendChild(span);

  tr.append(num, nameTd, dateTd, ageTd, starsTd, statusTd);
  return tr;
}

function render(){
  const list = visible().slice().sort((a, b) => {
    let x = a[sortKey], y = b[sortKey];
    if (typeof x === 'string') x = x.toLowerCase();
    if (typeof y === 'string') y = y.toLowerCase();
    return (x < y ? -1 : x > y ? 1 : 0) * dir;
  });

  $('count').textContent = list.length === rows.length
    ? list.length + ' repositories'
    : list.length + ' of ' + rows.length;

  const frag = document.createDocumentFragment();
  if (list.length){
    for (const r of list) frag.appendChild(buildRow(r));
  } else {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6; td.className = 'empty';
    td.textContent = 'Nothing matches these filters.';
    tr.appendChild(td);
    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);

  document.querySelectorAll('th[data-key]').forEach(th => {
    if (th.dataset.key === sortKey)
      th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });
}

document.querySelectorAll('th[data-key]').forEach(th => {
  th.classList.add('sortable');
  const arrow = document.createElement('span');
  arrow.className = 'arrow'; arrow.textContent = '\\u25B2';
  th.appendChild(arrow);
  th.addEventListener('click', () => {
    const key = th.dataset.key;
    dir = key === sortKey ? -dir : 1;
    sortKey = key;
    render();
  });
});

$('search').addEventListener('input', render);
$('filter').addEventListener('change', render);

document.querySelectorAll('[data-filter]').forEach(el => el.addEventListener('click', () => {
  $('filter').value = el.dataset.filter;
  $('search').value = '';
  render();
  $('repos').scrollIntoView({ behavior: 'smooth', block: 'start' });
}));

// Theme: saved preference wins, otherwise follow the OS colour scheme.
(function(){
  const root = document.documentElement;
  const btn = $('theme');
  function apply(light){
    root.dataset.light = light ? 'true' : 'false';
    btn.textContent = light ? 'Dark' : 'Light';
  }
  let saved = null;
  try { saved = localStorage.getItem('rf-theme'); } catch (e) {}
  if (saved === 'light') apply(true);
  else if (saved === 'dark') apply(false);
  else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) apply(true);
  btn.addEventListener('click', () => {
    const light = root.dataset.light !== 'true';
    apply(light);
    try { localStorage.setItem('rf-theme', light ? 'light' : 'dark'); } catch (e) {}
  });
})();

render();
"""


def generate_html_report(
    results: list[dict],
    errors: list[dict],
    path: str,
    cancelled: bool = False,
    total: int | None = None,
) -> None:
    """Write a standalone, dependency-free HTML report."""
    now = datetime.now(timezone.utc)
    results = sorted(
        results,
        key=lambda r: r.get("date") or datetime.min.replace(tzinfo=timezone.utc),
    )
    s = summarize(results, errors, now)

    rows_data: list[dict] = []
    for i, r in enumerate(results, 1):
        d = age_days(r, now)
        bucket_key = bucket_of(r, now)
        rows_data.append({
            "num": i,
            "name": r["name"],
            "url": r["url"],
            "date": f"{r['date']:%Y-%m-%d}" if d is not None else "",
            "age": age_str(d) if d is not None else "–",
            "days": d if d is not None else -1,
            "stars": r.get("stars", 0),
            "bucket": bucket_key,
            "label": STATUS_LABEL[bucket_key],
            "error": "",
        })

    # Unreachable rows are appended after the reachable ones.
    for i, e in enumerate(errors, len(results) + 1):
        rows_data.append({
            "num": i,
            "name": e["name"],
            "url": e["url"],
            "date": "",
            "age": "–",
            "days": -1,
            "stars": 0,
            "bucket": "unreachable",
            "label": "Unreachable",
            "error": e.get("error", ""),
        })

    # Safe embedding: turn '<' into a JSON-escaped form so a repo name can
    # never close the <script> tag or inject markup.
    raw = json.dumps(rows_data, ensure_ascii=False)
    rows_json = raw.replace("<", "\\u003c").replace(">", "\\u003e")

    bar = "".join(
        f'<i class="{key}" style="width:{s["counts"][key] / s["total_ok"] * 100:.4f}%"></i>'
        for key, _, _ in STATUS_BUCKETS if s["counts"][key] and s["total_ok"]
    )

    legend = "".join(
        f'<span><span class="dot {key}"></span>{_html.escape(label)} {_html.escape(rng)}</span>'
        for key, label, rng in STATUS_BUCKETS
    )

    def _tile(label, value, unit=""):
        unit_html = f' <span class="unit">{unit}</span>' if unit else ""
        return (f'<div class="tile"><dt>{label}</dt>'
                f'<dd>{value}{unit_html}</dd></div>')

    tiles = [
        _tile("Reachable", f"{s['total_ok']:,}",
              f"of {s['total']:,}" if s["total_err"] else ""),
        _tile("Updated &lt; 1 yr", f"{s['ratio']:.0%}"
              if s["live"] else "–", "of live repos"),
        _tile("Stars", f"{s['stars']:,}"),
        _tile("Median age", age_str(s["median_days"])
              if s["median_days"] is not None else "–"),
        _tile("Unreachable", f"{s['total_err']:,}" if s["total_err"] else "0"),
    ]

    err_section = ""
    if errors:
        err_rows = "".join(
            f'<tr><td class="num muted">{i}</td>'
            f'<td><a href="{_html.escape(e["url"])}" target="_blank" '
            f'rel="noopener noreferrer">{_html.escape(e["name"])}</a></td>'
            f'<td class="err-kind">{_html.escape(e.get("error", ""))}</td></tr>'
            for i, e in enumerate(errors, 1)
        )
        kinds = ", ".join(f"{n}× {_html.escape(k)}"
                          for k, n in s["error_kinds"].items())
        err_section = (
            f'<h2>Unreachable ({len(errors)})</h2>'
            f'<p class="sub">{kinds}</p>'
            f'<div class="table-wrap"><table>'
            f'<thead class="bar-thead"><tr><th class="num">#</th>'
            f'<th>Repository</th><th>Error</th></tr></thead>'
            f'<tbody>{err_rows}</tbody></table></div>'
        )

    banner = ""
    if cancelled:
        checked = s["total"]
        t = total if total is not None else checked
        banner = (f'<div class="banner">⚠️ Incomplete report — the run was '
                  f'cancelled after {checked} of {t} repositories were '
                  f'checked.</div>')

    filter_options = "".join(
        f'<option value="{key}">{label}</option>'
        for key, label, _ in STATUS_BUCKETS
    )
    filter_options = ('<option value="all">All statuses</option>' + filter_options
                      + '<option value="unreachable">Unreachable</option>')

    HTML = f"""<!DOCTYPE html>
<html lang="en" data-light="false">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Repository Freshness · {now:%Y-%m-%d}</title>
<style>{_CSS}</style>
</head>
<body>
<div class="wrap">
<header>
  <div>
    <h1>Repository Freshness</h1>
    <div class="sub">{s['total']:,} repositories · generated {now:%Y-%m-%d %H:%M} UTC</div>
  </div>
  <div class="spacer"></div>
  <span class="health"><b>{s['health_emoji']}</b> {s['health_label']}</span>
  <button id="theme" title="Toggle light / dark">Light</button>
</header>

{banner}

<dl class="tiles">{''.join(tiles)}</dl>

<div class="bar">{bar}</div>
<div class="legend">{legend}</div>

<h2 id="repos">Repositories</h2>
<div class="toolbar">
  <input type="search" id="search" placeholder="Filter by name, date or status…"
         autocomplete="off" autofocus>
  <select id="filter">
    {filter_options}
  </select>
  <span class="count" id="count"></span>
</div>
<div class="table-wrap">
<table>
<thead class="bar-thead"><tr>
  <th class="num" data-key="num">#</th>
  <th data-key="name">Repository</th>
  <th class="r" data-key="date">Last push</th>
  <th class="r age" data-key="days">Age</th>
  <th class="r" data-key="stars">Stars</th>
  <th data-key="label">Status</th>
</tr></thead>
<tbody id="body"></tbody>
</table>
</div>

{err_section}

<footer>Repo Freshness Checker v{VERSION} · buckets by age of last push:
🟢 &lt; 1 yr · 🟡 1-3 yrs · 🟠 3-5 yrs · 🔴 &gt; 5 yrs · 📦 archived · ❓ unknown</footer>
</div>
<script>window.__ROWS__ = {rows_json};</script>
<script>{_JS}</script>
</body>
</html>
"""

    Path(path).write_text(HTML, encoding="utf-8")

