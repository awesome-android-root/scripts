import {
  ageDays,
  ageString,
  bucket,
  STATUS_BUCKETS,
  STATUS_LABEL,
  summarize,
} from "../core/classification.ts";
import { VERSION } from "../constants.ts";
import {
  escapeHtml,
  formatInteger,
  percent,
  safeJsonForScript,
  utcDate,
  utcMinute,
} from "../core/format.ts";
import { writeTextAtomic } from "../storage/storage.ts";
import type { ErrorRecord, RepoRecord } from "../core/types.ts";
import type { ReportOptions } from "./markdown.ts";

interface HtmlRow {
  num: number;
  name: string;
  url: string;
  date: string;
  age: string;
  days: number;
  stars: number;
  bucket: string;
  label: string;
  error: string;
}

const CSS = `
:root{color-scheme:dark;--bg:#11111b;--surface:#1a1a26;--raised:#232331;--line:#2f2f40;--text:#d7d9e0;--dim:#8b8fa3;--faint:#818699;--link:#7aa2f7;--active:#7ec98f;--aging:#e0c274;--old:#dd9268;--stale:#e5748a;--archived:#8b8fa3;--unknown:#9aa0b5;--warn:#e0c274;--err:#e5748a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.wrap{max-width:1200px;margin:auto;padding:24px}a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;padding-bottom:12px;margin-bottom:16px;border-bottom:1px solid var(--line)}h1{font-size:18px;margin:0}h2{font-size:14px;margin:24px 0 10px}.sub,.muted{color:var(--dim)}.spacer{flex:1}.health{font-weight:600}
button,input,select{font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--line);border-radius:3px;padding:7px 10px}button{cursor:pointer;background:transparent;transition:background .12s,border-color .12s}button:hover:not(:disabled){background:var(--raised);border-color:#3d3d55}button:disabled{opacity:.45;cursor:not-allowed}input:focus-visible,select:focus-visible,button:focus-visible,th:focus-visible{outline:2px solid var(--link);outline-offset:2px}
.banner{border-block:1px solid var(--warn);color:var(--warn);padding:8px 0;margin-bottom:16px}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));margin:0 0 16px}.summary div{padding:8px 12px 8px 0;border-bottom:1px solid var(--line)}.summary dt{color:var(--dim);font-size:12px}.summary dd{margin:2px 0 0;font-size:16px;font-weight:600}.unit{color:var(--dim);font-size:12px;font-weight:400}
.bar{display:flex;height:6px;overflow:hidden;background:var(--raised);margin-bottom:10px}.bar i{height:100%}.bar .active,.tag.active,.swatch.active{background:var(--active)}.bar .aging,.tag.aging,.swatch.aging{background:var(--aging)}.bar .old,.tag.old,.swatch.old{background:var(--old)}.bar .stale,.tag.stale,.swatch.stale{background:var(--stale)}.bar .archived,.tag.archived,.swatch.archived{background:var(--archived)}.bar .unknown,.tag.unknown,.swatch.unknown{background:var(--unknown)}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--dim);font-size:12px;margin-bottom:16px}.legend .swatch{display:inline-block;width:8px;height:8px;margin-right:6px;vertical-align:baseline}.table-wrap{overflow-x:auto;border-block:1px solid var(--line)}table{width:100%;min-width:640px;border-collapse:collapse}th{text-align:left;color:var(--dim);font-size:12px;padding:8px 10px;border-bottom:1px solid var(--line);white-space:nowrap}th.sortable{cursor:pointer}th.sortable:hover{color:var(--text)}th[aria-sort]{color:var(--text)}td{padding:7px 10px;border-bottom:1px solid var(--line)}tbody tr:hover{background:var(--raised)}.r{text-align:right;font-variant-numeric:tabular-nums}.tag{padding:1px 5px;color:var(--bg);font-size:12px}.tag.unreachable{background:var(--err)}
.toolbar{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}.toolbar input{flex:1;min-width:180px}.count{margin-left:auto;color:var(--dim)}.copy-status{font-size:12px;color:var(--dim)}.empty{padding:24px;color:var(--faint)}.err-kind{color:var(--err)}footer{margin-top:28px;padding-top:12px;border-top:1px solid var(--line);color:var(--faint);font-size:12px}@media(max-width:640px){.wrap{padding:16px 12px}.num,.age{display:none}}
`;

const JS = `
const rows=window.__ROWS__,body=document.getElementById('body'),search=document.getElementById('search'),filter=document.getElementById('filter'),copyButton=document.getElementById('copy-links'),copyStatus=document.getElementById('copy-status');let key='date',dir=1,visibleRows=[];
function cell(row,text,cls=''){const td=document.createElement('td');td.className=cls;td.textContent=text;row.appendChild(td);return td}
function render(){const q=search.value.trim().toLowerCase(),list=rows.filter(r=>(filter.value==='all'||r.bucket===filter.value)&&(!q||(r.name+' '+r.date+' '+r.label+' '+r.error).toLowerCase().includes(q))).sort((a,b)=>{let x=a[key],y=b[key];if(typeof x==='string')x=x.toLowerCase();if(typeof y==='string')y=y.toLowerCase();return(x<y?-1:x>y?1:0)*dir});visibleRows=list;body.replaceChildren();for(const r of list){const tr=document.createElement('tr');cell(tr,r.num,'num muted');const name=cell(tr,''),a=document.createElement('a');if(/^https?:\\/\\//i.test(r.url)){a.href=r.url;a.target='_blank';a.rel='noopener noreferrer'}a.textContent=r.name;name.appendChild(a);cell(tr,r.date,'r muted');cell(tr,r.age,'r age');cell(tr,r.stars,'r muted');const status=cell(tr,''),tag=document.createElement('span');tag.className='tag '+r.bucket;tag.textContent=r.label;if(r.error)tag.title=r.error;status.appendChild(tag);body.appendChild(tr)}if(!list.length){const tr=document.createElement('tr'),td=cell(tr,rows.length?'Nothing matches these filters.':'No repositories were checked.','empty');td.colSpan=6;tr.appendChild(td);body.appendChild(tr)}document.getElementById('count').textContent=list.length===rows.length?list.length+' repositories':list.length+' of '+rows.length;copyButton.disabled=list.length===0;copyButton.textContent=filter.value==='all'?'Copy all links':'Copy '+filter.options[filter.selectedIndex].text+' links';copyStatus.textContent='';document.querySelectorAll('th[data-key]').forEach(th=>{if(th.dataset.key===key)th.setAttribute('aria-sort',dir>0?'ascending':'descending');else th.removeAttribute('aria-sort')})}
async function copyLinks(){const links=visibleRows.map(row=>row.url).filter(url=>/^https?:\\/\\//i.test(url));if(!links.length)return;const text=links.join('\\n');try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);else{const area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';document.body.appendChild(area);try{area.select();if(!document.execCommand('copy'))throw new Error('Clipboard access is unavailable in this browser.')}finally{area.remove()}}copyStatus.textContent='Copied '+links.length+' links.'}catch(error){copyStatus.textContent='Could not copy links: '+(error instanceof Error?error.message:String(error))}}
document.querySelectorAll('th[data-key]').forEach(th=>{th.classList.add('sortable');th.tabIndex=0;const sort=()=>{key=th.dataset.key;dir=key===window.__sortKey?-dir:1;window.__sortKey=key;render()};th.onclick=sort;th.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();sort()}}});search.oninput=render;filter.onchange=render;copyButton.onclick=copyLinks;render();
`;

function tile(label: string, value: string, unit = ""): string {
  return `<div><dt>${label}</dt><dd>${value}${unit ? ` <span class="unit">${unit}</span>` : ""}</dd></div>`;
}

export async function generateHtmlReport(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  path: string,
  options: ReportOptions = {},
): Promise<void> {
  await writeTextAtomic(
    path,
    renderHtmlReport(results, errors, options),
    0o644,
  );
}

export function renderHtmlReport(
  results: readonly RepoRecord[],
  errors: readonly ErrorRecord[],
  options: ReportOptions = {},
): string {
  const now = options.now ?? new Date();
  const ordered = [...results].sort(
    (a, b) =>
      (a.date?.getTime() ?? Number.MIN_SAFE_INTEGER) -
      (b.date?.getTime() ?? Number.MIN_SAFE_INTEGER),
  );
  const summary = summarize(ordered, errors, now);
  const rows: HtmlRow[] = ordered.map((record, index) => {
    const days = ageDays(record, now),
      bucketKey = bucket(record, now);
    const date = record.date;
    return {
      num: index + 1,
      name: record.name,
      url: record.url,
      date: date === null ? "" : utcDate(date),
      age: days === null ? "-" : ageString(days),
      days: days ?? -1,
      stars: record.stars,
      bucket: bucketKey,
      label: STATUS_LABEL[bucketKey],
      error: "",
    };
  });
  errors.forEach((error, index) =>
    rows.push({
      num: ordered.length + index + 1,
      name: error.name,
      url: error.url,
      date: "",
      age: "-",
      days: -1,
      stars: 0,
      bucket: "unreachable",
      label: "Unreachable",
      error: error.error,
    }),
  );
  const bar = STATUS_BUCKETS.filter(([key]) => summary.counts[key] > 0)
    .map(
      ([key]) =>
        `<i class="${key}" style="width:${(summary.counts[key] / Math.max(1, summary.totalOk)) * 100}%"></i>`,
    )
    .join("");
  const legend = STATUS_BUCKETS.map(
    ([key, label, range]) =>
      `<span><i class="swatch ${key}"></i>${label}: ${range}</span>`,
  ).join("");
  const tiles = [
    tile("Reachable", formatInteger(summary.totalOk)),
    tile(
      "Updated &lt; 1 yr",
      summary.live ? percent(summary.ratio) : "-",
      "of live repos",
    ),
    tile("Stars", formatInteger(summary.stars)),
    tile(
      "Median age",
      summary.medianDays === null ? "-" : ageString(summary.medianDays),
    ),
    tile("Unreachable", formatInteger(summary.totalErr)),
  ].join("");
  const errorRows = errors
    .map(
      (error, index) =>
        `<tr><td class="num muted">${ordered.length + index + 1}</td><td><a href="${escapeHtml(error.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(error.name)}</a></td><td class="err-kind">${escapeHtml(error.error)}</td></tr>`,
    )
    .join("");
  const errorSection = errors.length
    ? `<h2>Unreachable (${errors.length})</h2><div class="table-wrap"><table><thead><tr><th scope="col" class="num">#</th><th scope="col">Repository</th><th scope="col">Error</th></tr></thead><tbody>${errorRows}</tbody></table></div>`
    : "";
  const banner = options.cancelled
    ? `<div class="banner">Incomplete report - the run was cancelled after ${summary.total} of ${options.total ?? summary.total} repositories were checked (${Math.max(0, (options.total ?? summary.total) - summary.total)} unprocessed).</div>`
    : "";
  const filterOptions = `<option value="all">All statuses</option>${STATUS_BUCKETS.map(([key, label]) => `<option value="${key}">${label}</option>`).join("")}<option value="unreachable">Unreachable</option>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Repository Freshness - ${utcDate(now)}</title><style>${CSS}</style></head><body><div class="wrap">
<header><div><h1>Repository Freshness</h1><div class="sub">${formatInteger(summary.total)} repositories - generated ${utcMinute(now)} UTC</div></div><div class="spacer"></div><span class="health">${summary.healthLabel}</span></header>
${banner}<dl class="summary">${tiles}</dl><div class="bar">${bar}</div><div class="legend">${legend}</div><h2 id="repos">Repositories</h2>
<div class="toolbar"><input type="search" id="search" placeholder="Filter by name, date or status..." aria-label="Filter repositories" autocomplete="off"><select id="filter" aria-label="Filter by status">${filterOptions}</select><button id="copy-links" type="button" disabled>Copy all links</button><span id="copy-status" class="copy-status" role="status" aria-live="polite"></span><span class="count" id="count"></span></div>
<div class="table-wrap"><table><thead><tr><th scope="col" class="num" data-key="num">#</th><th scope="col" data-key="name">Repository</th><th scope="col" class="r" data-key="date">Last push</th><th scope="col" class="r age" data-key="days">Age</th><th scope="col" class="r" data-key="stars">Stars</th><th scope="col" data-key="label">Status</th><th scope="col" data-key="origin">Source</th></tr></thead><tbody id="body"></tbody></table></div>
${errorSection}<footer>Repo Freshness Checker v${VERSION} | buckets by age of last push: Active &lt;1 yr | Aging 1-3 yrs | Old 3-5 yrs | Stale &gt;5 yrs | Archived | Unknown</footer></div>
<script>window.__ROWS__ = ${safeJsonForScript(rows)};window.__sortKey='date';</script><script>${JS}</script></body></html>
`;
  return html;
}
