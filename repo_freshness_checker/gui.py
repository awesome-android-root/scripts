"""Tkinter GUI for the Repo Freshness Checker.

Rendering architecture (see brief section 7/8):
  * worker threads never touch Tk widgets directly - they push events onto a
    :class:`queue.Queue`;
  * the main thread drains the queue on a ~60 ms timer, batches the events and
    updates the model + Treeview incrementally (no full rebuild per result);
  * sort/filter changes trigger a single rebuild on demand.

Tkinter is imported defensively so that ``import gui`` (done by the CLI entry
point) never fails on a machine without Tk installed; the GUI itself raises a
clear error only when actually launched.
"""

from __future__ import annotations

import json
import queue
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote

from classify import STATUS_ORDER, age_days, age_str, summarize
from constants import (CONFIG_DIR, DEFAULT_WORKERS, GUI_CONFIG_FILE, VERSION)
from extraction import expand_input_paths, extract_repos, find_markdown_files
from outputs import resolve_output_paths
from processing import process_repos
from report_html import generate_html_report
from report_md import generate_report
from tokens import (check_token, clear_saved_token, load_token, save_token)

try:
    import tkinter as tk
    from tkinter import filedialog, messagebox, scrolledtext, ttk
    import webbrowser
    _TK_AVAILABLE = True
except ImportError:  # pragma: no cover - exercised only without Tk installed
    _TK_AVAILABLE = False


def sys_platform() -> str:
    return sys.platform


def os_startfile(path: str):
    import os
    os.startfile(path)  # type: ignore[attr-defined]


if _TK_AVAILABLE:

    class Palette:
        BG = "#1e1e2e"; SURFACE = "#2a2a3c"; SURF_ALT = "#313244"
        TEXT = "#cdd6f4"; SUBTEXT = "#a6adc8"; ACCENT = "#89b4fa"
        GREEN = "#a6e3a1"; RED = "#f38ba8"; YELLOW = "#f9e2af"
        BORDER = "#45475a"; HEADING = "#b4befe"

    def _build_theme(style: ttk.Style) -> str:
        theme = "freshness"
        available = style.theme_names()
        base = "alt" if "alt" in available else "default"
        style.theme_use(base)
        style.theme_create(theme, base, {
            "TFrame": {"configure": {"background": Palette.BG}},
            "TLabel": {"configure": {"background": Palette.BG,
                                     "foreground": Palette.TEXT}},
            "TButton": {"configure": {"background": Palette.SURFACE,
                                      "foreground": Palette.TEXT, "borderwidth": 0,
                                      "padding": (16, 6)},
                        "map": {"background": [("active", Palette.ACCENT),
                                               ("disabled", Palette.SURF_ALT)],
                                "foreground": [("active", Palette.BG),
                                               ("disabled", Palette.SUBTEXT)]}},
            "TCheckbutton": {"configure": {"background": Palette.BG,
                                           "foreground": Palette.TEXT}},
            "TEntry": {"configure": {"fieldbackground": Palette.SURF_ALT,
                                     "foreground": Palette.TEXT,
                                     "insertcolor": Palette.TEXT}},
            "TSpinbox": {"configure": {"fieldbackground": Palette.SURF_ALT,
                                       "foreground": Palette.TEXT,
                                       "buttonbackground": Palette.SURFACE}},
            "TLabelFrame": {"configure": {"background": Palette.BG,
                                          "foreground": Palette.HEADING,
                                          "borderwidth": 1}},
            "TProgressbar": {"configure": {"background": Palette.ACCENT,
                                          "troughcolor": Palette.SURF_ALT,
                                          "borderwidth": 0}},
            "Horizontal.TProgressbar": {"configure": {"background": Palette.ACCENT,
                                                      "troughcolor": Palette.SURF_ALT,
                                                      "borderwidth": 0}},
        })
        style.configure("Accent.TButton", background=Palette.ACCENT,
                        foreground=Palette.BG, font=("sans-serif", 10, "bold"))
        style.map("Accent.TButton",
                  background=[("active", "#74c7ec"),
                              ("disabled", Palette.SURF_ALT)],
                  foreground=[("disabled", Palette.SUBTEXT)])
        style.configure("Stop.TButton", background=Palette.RED,
                        foreground=Palette.TEXT)
        style.map("Stop.TButton",
                  background=[("active", "#e64553"),
                              ("disabled", Palette.SURF_ALT)])
        style.configure("Status.TLabel", background=Palette.SURFACE,
                        foreground=Palette.SUBTEXT, relief="sunken",
                        padding=(8, 2))
        style.configure("Heading.TLabel", font=("sans-serif", 11, "bold"),
                        foreground=Palette.HEADING)
        style.theme_use(theme)
        return theme

    class App(tk.Tk):
        def __init__(self):
            super().__init__()
            self.title(f"GitHub Repo Freshness Checker  v{VERSION}")
            self.geometry("880x680")
            self.minsize(720, 520)
            self.cancel_event = threading.Event()
            self.running = False
            self.input_files: list[str] = []
            self.tok_ok: str | None = None
            self.tok_info: dict | None = None
            self._verify_job: str | None = None
            self._verify_gen = 0
            self._ok_count = self._err_count = 0

            self._alive = True
            self._event_queue: "queue.Queue" = queue.Queue()
            self._full_refresh_pending = False

            style = ttk.Style(self)
            _build_theme(style)
            self.configure(bg=Palette.BG)
            self.option_add("*foreground", Palette.TEXT)
            self.option_add("*background", Palette.BG)
            self._tk_config()
            self._build()
            self._setup_keys()
            self._setup_drag_drop()
            saved = load_token()
            if saved:
                self.tok_var.set(saved)
                self.after(200, self._verify_token)
            self._load_config()
            self.protocol("WM_DELETE_WINDOW", self._on_close)
            self.after(60, self._pump)

        # ── style helpers ──────────────────────────────────────
        def _tk_config(self):
            self.option_add("*Entry.background", Palette.SURF_ALT)
            self.option_add("*Entry.foreground", Palette.TEXT)
            self.option_add("*Entry.insertBackground", Palette.TEXT)
            self.option_add("*Listbox.background", Palette.SURF_ALT)
            self.option_add("*Listbox.foreground", Palette.TEXT)
            self.option_add("*Text.background", Palette.SURF_ALT)
            self.option_add("*Text.foreground", Palette.TEXT)
            self.option_add("*Text.insertBackground", Palette.TEXT)

        # ── layout ─────────────────────────────────────────────
        def _build(self):
            pad = dict(padx=8, pady=5)
            main = ttk.Frame(self, padding=14)
            main.pack(fill="both", expand=True)

            header = ttk.Frame(main)
            header.pack(fill="x", **pad)
            ttk.Label(header, text="🔍 Repo Freshness Checker",
                      style="Heading.TLabel").pack(side="left")
            ttk.Label(header, text=f"v{VERSION}",
                      foreground=Palette.SUBTEXT).pack(side="left", padx=(6, 0))
            ttk.Label(header,
                      text="Checks last-push freshness of GitHub repos "
                           "listed in Markdown files",
                      foreground=Palette.SUBTEXT).pack(side="left", padx=(10, 0))

            tf = ttk.LabelFrame(main, text="Authentication", padding=10)
            tf.pack(fill="x", **pad)

            row0 = ttk.Frame(tf)
            row0.pack(fill="x")
            ttk.Label(row0, text="Personal Access Token:").pack(side="left")
            self.tok_var = tk.StringVar()
            self.tok_entry = tk.Entry(row0, textvariable=self.tok_var,
                                      width=48, show="●",
                                      bg=Palette.SURF_ALT, fg=Palette.TEXT,
                                      insertbackground=Palette.TEXT,
                                      relief="flat", highlightthickness=1,
                                      highlightbackground=Palette.BORDER,
                                      highlightcolor=Palette.ACCENT)
            self.tok_entry.pack(side="left", fill="x", expand=True, padx=6)
            self._show_tok = False
            self.eye_btn = ttk.Button(row0, text="Show", width=5,
                                      command=self._toggle_tok)
            self.eye_btn.pack(side="left", padx=1)
            self.verify_btn = ttk.Button(row0, text="Verify", width=7,
                                         command=self._verify_token)
            self.verify_btn.pack(side="left", padx=1)
            ttk.Button(row0, text="Save", width=5,
                       command=self._save_tok).pack(side="left", padx=1)
            ttk.Button(row0, text="Clear", width=5,
                       command=self._clear_tok).pack(side="left", padx=1)
            self.tok_var.trace_add("write", self._on_tok_typed)

            row1 = ttk.Frame(tf)
            row1.pack(fill="x", pady=(6, 0))
            self.tok_status = tk.Label(row1, text="Not verified",
                                       fg=Palette.SUBTEXT, bg=Palette.BG,
                                       anchor="w", font=("sans-serif", 9))
            self.tok_status.pack(side="left", fill="x", expand=True)
            link_lbl = tk.Label(row1, text="Generate a token ↗",
                                fg=Palette.ACCENT, bg=Palette.BG,
                                cursor="hand2", font=("sans-serif", 9))
            link_lbl.pack(side="right")
            link_lbl.bind("<Button-1>", lambda e: webbrowser.open(
                "https://github.com/settings/tokens"))
            link_lbl.bind("<Enter>", lambda e: link_lbl.configure(
                font=("sans-serif", 9, "underline")))
            link_lbl.bind("<Leave>", lambda e: link_lbl.configure(
                font=("sans-serif", 9)))

            ff = ttk.LabelFrame(main, text="Files", padding=10)
            ff.pack(fill="x", **pad)

            fi0 = ttk.Frame(ff)
            fi0.pack(fill="x")
            ttk.Label(fi0, text="Input folder / file:").pack(side="left")
            self.in_var = tk.StringVar()
            self.in_entry = tk.Entry(fi0, textvariable=self.in_var,
                                     bg=Palette.SURF_ALT, fg=Palette.TEXT,
                                     insertbackground=Palette.TEXT,
                                     relief="flat", highlightthickness=1,
                                     highlightbackground=Palette.BORDER,
                                     highlightcolor=Palette.ACCENT)
            self.in_entry.pack(side="left", fill="x", expand=True, padx=6)
            ttk.Button(fi0, text="Choose folder…",
                       command=self._browse_in).pack(side="left")
            ttk.Button(fi0, text="Choose file…",
                       command=self._browse_file).pack(side="left", padx=(4, 0))

            fi1 = ttk.Frame(ff)
            fi1.pack(fill="x", pady=(8, 0))
            ttk.Label(fi1, text="Output file:").pack(side="left")
            self.out_var = tk.StringVar(value="freshness_report.md")
            self.out_entry = tk.Entry(fi1, textvariable=self.out_var,
                                      bg=Palette.SURF_ALT, fg=Palette.TEXT,
                                      insertbackground=Palette.TEXT,
                                      relief="flat", highlightthickness=1,
                                      highlightbackground=Palette.BORDER,
                                      highlightcolor=Palette.ACCENT)
            self.out_entry.pack(side="left", fill="x", expand=True, padx=6)
            ttk.Button(fi1, text="Browse…",
                       command=self._browse_out).pack(side="left")

            fi2 = ttk.Frame(ff)
            fi2.pack(fill="x", pady=(8, 0))
            ttk.Label(fi2, text="Format:").pack(side="left")
            self.fmt_var = tk.StringVar(value="both")
            ttk.Radiobutton(fi2, text="Markdown", value="md",
                            variable=self.fmt_var).pack(side="left")
            ttk.Radiobutton(fi2, text="HTML", value="html",
                            variable=self.fmt_var).pack(side="left", padx=6)
            ttk.Radiobutton(fi2, text="Both", value="both",
                            variable=self.fmt_var).pack(side="left")
            ttk.Label(fi2, text="   HTML gets an interactive filter and sort",
                      foreground=Palette.SUBTEXT).pack(side="left")

            cf = ttk.Frame(main)
            cf.pack(fill="x", **pad)
            self.start_btn = ttk.Button(cf, text="▶  Start Checking",
                                        style="Accent.TButton",
                                        command=self._start)
            self.start_btn.pack(side="left")
            self.stop_btn = ttk.Button(cf, text="⬛  Stop",
                                       style="Stop.TButton",
                                       command=self._stop, state="disabled")
            self.stop_btn.pack(side="left", padx=6)
            self.open_btn = ttk.Button(cf, text="📂 Open Report",
                                       command=self._open_report,
                                       state="disabled")
            self.open_btn.pack(side="left")
            ttk.Label(cf, text="Workers:").pack(side="left", padx=(24, 2))
            self.workers_var = tk.IntVar(value=DEFAULT_WORKERS)
            self.workers_spin = ttk.Spinbox(cf, from_=1, to=50, width=4,
                                            textvariable=self.workers_var)
            self.workers_spin.pack(side="left")

            pf = ttk.Frame(main)
            pf.pack(fill="x", **pad)
            self.prog = ttk.Progressbar(pf, mode="determinate")
            self.prog.pack(side="left", fill="x", expand=True)
            self.prog_lbl = ttk.Label(pf, text="  0 / 0", width=30)
            self.prog_lbl.pack(side="left", padx=6)

            nb = ttk.Notebook(main)
            nb.pack(fill="both", expand=True, **pad)
            self.notebook = nb

            results_tab = ttk.Frame(nb, padding=6)
            nb.add(results_tab, text="Results")

            summary_bar = ttk.Frame(results_tab)
            summary_bar.pack(fill="x", pady=(0, 6))
            self.health_lbl = ttk.Label(summary_bar, text="—",
                                        font=("sans-serif", 11, "bold"))
            self.health_lbl.pack(side="left")
            self.summary_lbl = ttk.Label(summary_bar, text="No results yet",
                                         foreground=Palette.SUBTEXT)
            self.summary_lbl.pack(side="left", padx=10)

            fb = ttk.Frame(results_tab)
            fb.pack(fill="x", pady=(0, 6))
            ttk.Label(fb, text="🔍").pack(side="left")
            self.search_var = tk.StringVar()
            self.search_entry = ttk.Entry(fb, textvariable=self.search_var,
                                          width=30)
            self.search_entry.pack(side="left", fill="x", expand=True, padx=(4, 8))
            self.filter_var = tk.StringVar(value="All")
            self.status_filter = ttk.Combobox(
                fb, textvariable=self.filter_var, width=12, state="readonly",
                values=["All", "Active", "Aging", "Old", "Stale", "Archived",
                        "Unknown", "Unreachable"])
            self.status_filter.pack(side="left")
            ttk.Button(fb, text="Clear Filters",
                       command=self._clear_filters).pack(side="left", padx=6)
            self.row_count_lbl = ttk.Label(fb, text="",
                                           foreground=Palette.SUBTEXT)
            self.row_count_lbl.pack(side="left", padx=8)

            columns = ("name", "date", "age", "stars", "status")
            self.tree = ttk.Treeview(results_tab, columns=columns,
                                     show="headings", selectmode="browse")
            headings = {
                "name": ("Repository", 280, "w"),
                "date": ("Last push", 110, "e"),
                "age": ("Age", 70, "e"),
                "stars": ("Stars", 70, "e"),
                "status": ("Status", 100, "w"),
            }
            for key, (label, width, anchor) in headings.items():
                self.tree.heading(key, text=label,
                                  command=lambda c=key: self._sort_by(c))
                self.tree.column(key, width=width, anchor=anchor,
                                 stretch=(key == "name"))
            vsb = ttk.Scrollbar(results_tab, orient="vertical",
                                command=self.tree.yview)
            self.tree.configure(yscrollcommand=vsb.set)
            tree_wrap = ttk.Frame(results_tab)
            tree_wrap.pack(fill="both", expand=True)
            self.tree.pack(side="left", fill="both", expand=True)
            vsb.pack(side="right", fill="y")

            self.tree.tag_configure("stale", foreground=Palette.RED)
            self.tree.tag_configure("old", foreground="#fab387")
            self.tree.tag_configure("archived", foreground=Palette.SUBTEXT)
            self.tree.tag_configure("unknown", foreground="#9aa0b5")
            self.tree.tag_configure("error", foreground=Palette.RED)
            self.tree.bind("<Double-1>", self._open_selected)
            self.tree.bind("<Return>", self._open_selected)
            self.tree.bind("<Control-c>", self._copy_selected)

            self._sort_col = "date"
            self._sort_desc = False
            self._rows: list[dict] = []
            self._next_iid = 0

            self.search_var.trace_add("write", lambda *_: self._on_filter_change())
            self.filter_var.trace_add("write", lambda *_: self._on_filter_change())

            log_tab = ttk.Frame(nb, padding=6)
            nb.add(log_tab, text="Log")

            if sys_platform() == "win32":
                log_font = ("Consolas", 10)
            elif sys_platform() == "darwin":
                log_font = ("Menlo", 11)
            else:
                log_font = ("monospace", 10)

            self.log = scrolledtext.ScrolledText(
                log_tab, height=12, state="disabled", wrap="word",
                font=log_font, bg=Palette.SURF_ALT, fg=Palette.TEXT,
                insertbackground=Palette.TEXT, relief="flat", borderwidth=0,
                padx=6, pady=4)
            self.log.pack(fill="both", expand=True)
            self.log.tag_config("ok", foreground=Palette.GREEN)
            self.log.tag_config("err", foreground=Palette.RED)
            self.log.tag_config("info", foreground=Palette.SUBTEXT)
            self.log.tag_config("warn", foreground=Palette.YELLOW)
            self.log.tag_config("accent", foreground=Palette.ACCENT)
            self.log.tag_config("bold", font=(log_font[0], log_font[1], "bold"))

            self.status_var = tk.StringVar(value="Ready")
            status_bar = ttk.Label(main, textvariable=self.status_var,
                                   style="Status.TLabel")
            status_bar.pack(fill="x", **pad)

        # ── drag & drop (best-effort) ─────────────────────────
        def _setup_drag_drop(self):
            try:
                self.in_entry.drop_target_register("*")
                self.in_entry.dnd_bind("<<Drop>>", self._on_drop)
                self.in_entry.master.drop_target_register("*")
                self.in_entry.master.dnd_bind("<<Drop>>", self._on_drop)
            except (AttributeError, tk.TclError):
                # Standard Tk has no drag-and-drop; the paste-path fallback
                # is the supported way to enter a path by hand.
                self.in_entry.bind("<Button-3>", self._paste_context_menu)
                self.in_entry.bind("<<Paste>>", self._on_paste)

        def _on_drop(self, event):
            raw = getattr(event, "data", "")
            if not raw:
                return
            path = raw.strip("{}").strip()
            if path.startswith("file://"):
                path = path[7:]
            elif path.startswith("file:"):
                path = path[5:]
            path = unquote(path)
            self._apply_path(path)

        def _on_paste(self, event=None):
            self.after(10, self._check_clipboard_for_path)

        def _paste_context_menu(self, event):
            menu = tk.Menu(self, tearoff=0, bg=Palette.SURFACE,
                           fg=Palette.TEXT, activebackground=Palette.ACCENT,
                           activeforeground=Palette.BG)
            menu.add_command(label="Paste path",
                             command=self._check_clipboard_for_path)
            menu.add_command(label="Browse folder…", command=self._browse_in)
            menu.tk_popup(event.x_root, event.y_root)

        def _check_clipboard_for_path(self):
            try:
                raw = self.clipboard_get().strip()
            except (tk.TclError, OSError):
                return
            path = raw.strip("'\"")
            if path.startswith("file://"):
                path = path[7:]
            self._apply_path(path)

        def _apply_path(self, path: str):
            p = Path(path)
            if p.is_dir():
                self.input_files = find_markdown_files(p)
                self._update_input_display()
            elif p.is_file():
                self.input_files = [str(p.resolve())]
                self._update_input_display()

        # ── keyboard shortcuts ────────────────────────────────
        def _setup_keys(self):
            self.bind("<Control-o>", lambda e: self._browse_in())
            self.bind("<Control-s>", lambda e: self._save_tok())
            self.bind("<Control-Return>", lambda e: self._start())
            self.bind("<Control-f>", lambda e: self._focus_search())
            self.bind("<Control-c>", lambda e: self._copy_selected())
            self.bind("<Escape>", lambda e: self._stop())
            self.out_entry.bind("<Return>", lambda e: self._start())
            self.tok_entry.bind("<Return>", lambda e: self._verify_token())

        def _focus_search(self, event=None):
            self.search_entry.focus_set()
            self.search_entry.select_range(0, "end")
            return "break"

        # ── config persistence ────────────────────────────────
        def _load_config(self):
            try:
                if GUI_CONFIG_FILE.exists():
                    data = json.loads(GUI_CONFIG_FILE.read_text())
                    if "last_input" in data:
                        saved = data["last_input"]
                        if isinstance(saved, str):
                            saved = [saved]
                        self.input_files = []
                        for p in saved:
                            if Path(p).is_dir():
                                self.input_files.extend(find_markdown_files(p))
                            elif Path(p).is_file():
                                self.input_files.append(str(Path(p)))
                        self._update_input_display()
                    if "last_output" in data:
                        self.out_var.set(data["last_output"])
                    if "last_workers" in data:
                        self.workers_var.set(data["last_workers"])
                    if "last_format" in data:
                        self.fmt_var.set(data["last_format"])
            except (json.JSONDecodeError, OSError, tk.TclError):
                pass

        def _save_config(self):
            try:
                CONFIG_DIR.mkdir(parents=True, exist_ok=True)
                data = {
                    "last_input": self.input_files,
                    "last_output": self.out_var.get(),
                    "last_workers": self.workers_var.get(),
                    "last_format": self.fmt_var.get(),
                }
                GUI_CONFIG_FILE.write_text(json.dumps(data, indent=2),
                                          encoding="utf-8")
            except OSError:
                pass

        # ── token handling ────────────────────────────────────
        def _toggle_tok(self):
            self._show_tok = not self._show_tok
            self.tok_entry.config(show="" if self._show_tok else "●")
            self.eye_btn.config(text="Hide" if self._show_tok else "Show")

        def _on_tok_typed(self, *_):
            typed = self.tok_var.get().strip()
            if typed == (self.tok_ok or ""):
                return
            self.tok_ok = None
            self._set_tok_status("Not verified", Palette.SUBTEXT)
            if self._verify_job:
                self.after_cancel(self._verify_job)
            if not typed:
                self._set_tok_status(
                    "No token - unauthenticated (60 requests/hour)",
                    Palette.YELLOW)
                return
            self._verify_job = self.after(1200, self._verify_token)

        def _set_tok_status(self, text: str, color: str):
            self.tok_status.config(text=text, fg=color)

        def _verify_token(self, event=None):
            token = self.tok_var.get().strip()
            self._verify_job = None
            if not token:
                self._set_tok_status(
                    "No token - unauthenticated (60 requests/hour)",
                    Palette.YELLOW)
                return None
            gen = self._verify_gen + 1
            self._verify_gen = gen
            self.verify_btn.config(state="disabled", text="Checking")
            self._set_tok_status("Checking token with GitHub …",
                                 Palette.SUBTEXT)
            threading.Thread(target=self._verify_worker, args=(token, gen),
                             daemon=True).start()
            return None

        def _verify_worker(self, token: str, gen: int):
            info = check_token(token)
            self.after(0, lambda: self._apply_token_info(info, token, gen))

        def _apply_token_info(self, info: dict, token: str | None = None,
                              gen: int | None = None):
            self.verify_btn.config(state="normal", text="Verify")
            # Ignore stale results: newer typing or a newer verification wins.
            if gen is not None and gen != self._verify_gen:
                return
            if token is not None and token != self.tok_var.get().strip():
                return
            self.tok_info = info
            self.tok_ok = token if info["ok"] else None
            color = {"ok": Palette.GREEN, "warn": Palette.YELLOW,
                     "error": Palette.RED}[info["level"]]
            prefix = {"ok": "✓", "warn": "⚠", "error": "✗"}[info["level"]]
            msg = f"{prefix} {info['message']}"
            if info["ok"] and info["limit"]:
                msg += f" · {info['limit']:,} requests/hour"
            self._set_tok_status(msg, color)

        def _save_tok(self):
            t = self.tok_var.get().strip()
            if not t:
                self._set_tok_status("Nothing to save", Palette.YELLOW)
                return
            if self.tok_ok != t:
                self._verify_token()
                messagebox.showinfo(
                    "Verifying token",
                    "Checking the token with GitHub first — save it once it "
                    "comes back valid.")
                return
            save_token(t)
            self._set_tok_status("✓ Saved to token store", Palette.GREEN)

        def _clear_tok(self):
            self.tok_var.set("")
            clear_saved_token()
            self._set_tok_status("Token removed", Palette.SUBTEXT)

        # ── file browsing ─────────────────────────────────────
        def _browse_in(self):
            folder = filedialog.askdirectory(
                title="Select folder containing Markdown files")
            if folder:
                self.input_files = find_markdown_files(folder)
                if not self.input_files:
                    messagebox.showwarning(
                        "No Markdown files",
                        "The selected folder contains no Markdown files.")
                self._update_input_display()

        def _browse_file(self):
            f = filedialog.askopenfilename(
                title="Select a Markdown file",
                filetypes=[("Markdown", "*.md"), ("All files", "*.*")])
            if f:
                self.input_files = [str(Path(f).resolve())]
                self._update_input_display()

        def _update_input_display(self):
            if len(self.input_files) == 1:
                self.in_var.set(self.input_files[0])
            elif self.input_files:
                self.in_var.set(f"{len(self.input_files)} Markdown files found")
            else:
                self.in_var.set("")

        def _browse_out(self):
            fmt = self.fmt_var.get()
            if fmt == "html":
                types, ext = [("HTML", "*.html")], ".html"
            elif fmt == "both":
                types, ext = [("Markdown", "*.md"), ("HTML", "*.html")], ".md"
            else:
                types, ext = [("Markdown", "*.md")], ".md"
            p = filedialog.asksaveasfilename(
                title="Save report as", defaultextension=ext,
                filetypes=types)
            if p:
                self.out_var.set(p)

        def _report_paths(self, fmt: str | None = None) -> list[str]:
            return resolve_output_paths(self.out_var.get().strip(),
                                        fmt or self.fmt_var.get())

        def _open_report(self):
            fmt = self.fmt_var.get()
            paths = self._report_paths(fmt)
            existing = [p for p in paths if Path(p).exists()]
            if not existing:
                messagebox.showerror(
                    "No report",
                    f"Report not found at:\n{paths[0]}\n\nRun a check first.")
                return
            target = existing[-1]
            import platform, subprocess
            s = platform.system()
            if s == "Darwin":
                subprocess.Popen(["open", target])
            elif s == "Windows":
                os_startfile(target)
            else:
                subprocess.Popen(["xdg-open", target])

        # ── logging ───────────────────────────────────────────
        def _sanitize(self, text: str) -> str:
            token = self.tok_var.get().strip()
            if token and token in text:
                text = text.replace(token, "***")
            return text

        def _log(self, msg: str):
            msg = self._sanitize(msg)
            self.log.config(state="normal")
            tag = None
            if msg.startswith(("✅", "📝")):
                tag = "ok"
            elif msg.startswith(("❌", "💥")):
                tag = "err"
            elif msg.startswith(("⏳", "⚠")):
                tag = "warn"
            elif msg.startswith(("🔑", "⚙", "🔍", "📂")):
                tag = "accent"
            elif msg.startswith("["):
                tag = "info"
            if tag:
                self.log.insert("end", msg + "\n", tag)
            else:
                self.log.insert("end", msg + "\n")
            self.log.see("end")
            self.log.config(state="disabled")

        def _set_status(self, msg: str):
            self.status_var.set(self._sanitize(msg))

        # ── results table ─────────────────────────────────────
        def _status_of(self, record: dict) -> tuple[str, str, str]:
            if "error" in record:
                return "Unreachable", "error", "Unreachable"
            days = age_days(record, datetime.now(timezone.utc))
            if record.get("archived"):
                return "📦 Archived", "archived", "Archived"
            if days is None:
                return "❓ Unknown", "unknown", "Unknown"
            key = {"active": "🟢 Active", "aging": "🟡 Aging",
                   "old": "🟠 Old", "stale": "🔴 Stale"}[self._days_bucket(days)]
            return key, self._days_tag(days), self._days_status(days)

        @staticmethod
        def _days_bucket(days: int) -> str:
            if days > 5 * 365:
                return "stale"
            if days > 3 * 365:
                return "old"
            if days > 365:
                return "aging"
            return "active"

        @staticmethod
        def _days_tag(days: int) -> str:
            if days > 5 * 365:
                return "stale"
            if days > 3 * 365:
                return "old"
            if days > 365:
                return "aging"
            return "active"

        @staticmethod
        def _days_status(days: int) -> str:
            if days > 5 * 365:
                return "Stale"
            if days > 3 * 365:
                return "Old"
            if days > 365:
                return "Aging"
            return "Active"

        def _append_rows(self, records: list[dict]):
            new_model: list[dict] = []
            for rec in records:
                label, tag, status_key = self._status_of(rec)
                if "error" in rec:
                    values = (rec["name"], "—", "—", "—", label)
                    text = (rec["name"] + " " + label + " "
                            + rec.get("error", "")).lower()
                    self._err_count += 1
                    days = 0
                else:
                    date = rec["date"]
                    days = age_days(rec, datetime.now(timezone.utc))
                    values = (rec["name"],
                              f"{date:%Y-%m-%d}" if date else "n/a",
                              age_str(days) if days is not None else "–",
                              f"{rec['stars']:,}",
                              label)
                    text = (rec["name"] + " " + values[1] + " "
                            + label).lower()
                    self._ok_count += 1
                self._next_iid += 1
                iid = f"r{self._next_iid}"
                row = {
                    "iid": iid, "values": values, "tags": (tag,),
                    "text": text, "status": status_key,
                    "date": values[1],
                    "days": days if days is not None else 0,
                    "stars": rec.get("stars", -1),
                    "error": "error" in rec,
                }
                self._rows.append(row)
                new_model.append(row)

            if self._full_refresh_pending:
                self._full_refresh_pending = False
                self._refresh_table()
                return

            for row in new_model:
                if self._passes_filter(row):
                    self.tree.insert("", "end", iid=row["iid"],
                                     values=row["values"], tags=row["tags"])
            self._update_row_count()

        def _clear_rows(self):
            self._rows.clear()
            self._next_iid = 0
            self._ok_count = self._err_count = 0
            self.tree.delete(*self.tree.get_children())
            self.summary_lbl.config(text="No results yet")
            self.health_lbl.config(text="—")
            self.row_count_lbl.config(text="")
            self.prog["value"] = 0
            self.prog_lbl.config(text="  0 / 0")

        def _on_filter_change(self):
            self._full_refresh_pending = True

        def _passes_filter(self, row: dict) -> bool:
            status = self.filter_var.get()
            if status != "All" and row["status"] != status:
                return False
            needle = self.search_var.get().strip().lower()
            if needle and needle not in row["text"]:
                return False
            return True

        def _visible_rows(self) -> list[dict]:
            rows = self._rows
            needle = self.search_var.get().strip().lower()
            status = self.filter_var.get()
            if needle:
                rows = [r for r in rows if needle in r["text"]]
            if status != "All":
                rows = [r for r in rows if r["status"] == status]

            col = self._sort_col
            if col == "name":
                key = lambda r: r["values"][0].lower()
            elif col == "date":
                key = lambda r: r["date"]
            elif col == "age":
                key = lambda r: r["days"]
            elif col == "stars":
                key = lambda r: r["stars"]
            else:
                key = lambda r: STATUS_ORDER.get(r["status"], 9)
            ordered = sorted(rows, key=key, reverse=self._sort_desc)
            reachable = [r for r in ordered if not r["error"]]
            unreachable = [r for r in ordered if r["error"]]
            return reachable + unreachable

        def _refresh_table(self):
            visible = self._visible_rows()
            selected = self.tree.selection()
            keep = selected[0] if selected else None
            self.tree.delete(*self.tree.get_children())
            for row in visible:
                self.tree.insert("", "end", iid=row["iid"],
                                 values=row["values"], tags=row["tags"])
            if keep and self.tree.exists(keep):
                self.tree.selection_set(keep)
                self.tree.see(keep)
            self._update_row_count()

        def _update_row_count(self):
            total = len(self._rows)
            shown = len(self.tree.get_children())
            if shown != total:
                self.row_count_lbl.config(text=f"{shown} of {total} shown")
            else:
                self.row_count_lbl.config(text=f"{total} repos")

        def _sort_by(self, column: str):
            if self._sort_col == column:
                self._sort_desc = not self._sort_desc
            else:
                self._sort_col = column
                self._sort_desc = column in ("date", "age", "stars")
            self._full_refresh_pending = True

        def _clear_filters(self):
            self.search_var.set("")
            self.filter_var.set("All")

        def _finish_table(self, results: list[dict], errors: list[dict]):
            stats = summarize(results, errors, datetime.now(timezone.utc))
            self.health_lbl.config(text=stats["health"])
            colour = {"Excellent": Palette.GREEN, "Fair": Palette.YELLOW,
                      "Poor": "#fab387", "Critical": Palette.RED}.get(
                          stats["health_label"], Palette.TEXT)
            self.health_lbl.config(foreground=colour)
            parts = [f"{stats['total']} checked",
                     f"{stats['total_ok']} reachable",
                     f"{stats['total_err']} unreachable",
                     f"{stats['stars']:,} stars"]
            if stats["median_days"] is not None:
                parts.append(f"median age {age_str(stats['median_days'])}")
            self.summary_lbl.config(text="  ·  ".join(parts))
            self._full_refresh_pending = True
            self._refresh_table()

        def _open_selected(self, *_):
            selection = self.tree.selection()
            if not selection:
                return
            iid = selection[0]
            for row in self._rows:
                if row["iid"] == iid:
                    webbrowser.open(f"https://github.com/{row['values'][0]}")
                    return

        def _copy_selected(self, *_):
            selection = self.tree.selection()
            if not selection:
                return
            for row in self._rows:
                if row["iid"] == selection[0]:
                    self.clipboard_clear()
                    self.clipboard_append(row["values"][0])
                    self._set_status(f"Copied {row['values'][0]}")
                    return

        def _progress(self, cur, total, dyn_info=None):
            pct = cur / total * 100 if total else 0
            self.prog["value"] = pct
            label = f"  {cur} / {total}"
            if dyn_info and dyn_info.get("eta", 0) > 0:
                eta = dyn_info["eta"]
                if eta >= 3600:
                    label += f"  ·  ETA {eta/3600:.0f}h"
                elif eta >= 60:
                    label += f"  ·  ETA {eta/60:.0f}m"
                else:
                    label += f"  ·  ETA {eta:.0f}s"
            label += f"  ·  ✓{self._ok_count} ✗{self._err_count}"
            self.prog_lbl.config(text=label)

        # ── event queue plumbing ──────────────────────────────
        def _emit(self, *event):
            self._event_queue.put(event)

        def _safe_log(self, msg):
            self._emit("log", msg)

        def _safe_status(self, msg):
            self._emit("status", msg)

        def _safe_progress(self, cur, total, dyn_info=None):
            self._emit("progress", cur, total, dyn_info)

        def _safe_row(self, record):
            self._emit("result", record)

        def _pump(self):
            if not self._alive:
                return
            batch: list = []
            try:
                while True:
                    batch.append(self._event_queue.get_nowait())
            except queue.Empty:
                pass

            if batch:
                logs, status, progress, rows, dialog, done, finish = (
                    [], None, None, [], None, None, False)
                for ev in batch:
                    t = ev[0]
                    if t == "log":
                        logs.append(ev[1])
                    elif t == "status":
                        status = ev[1]
                    elif t == "progress":
                        progress = ev[1:]
                    elif t == "result":
                        rows.append(ev[1])
                    elif t == "dialog":
                        dialog = ev[1:]
                    elif t == "done":
                        done = ev[1:]
                    elif t == "finish":
                        finish = True

                for m in logs:
                    self._log(m)
                if status is not None:
                    self._set_status(status)
                if progress is not None:
                    self._progress(*progress)
                if rows:
                    self._append_rows(rows)
                if dialog is not None:
                    messagebox.showerror(dialog[0], dialog[1])
                if done is not None:
                    self._on_done(*done)
                if finish:
                    self._finish()
                    self._save_config()

            self.after(60, self._pump)

        def _on_done(self, results, errors, cancelled, total):
            self._finish_table(results, errors)
            if cancelled:
                self._set_status("Cancelled")
                self._log("⛔ Run cancelled - partial report saved.")
            else:
                self._set_status(
                    f"Done — {len(results)} of "
                    f"{len(results) + len(errors)} repos reported")
            self.open_btn.config(state="normal")

        def _finish(self):
            self.running = False
            self.start_btn.config(state="normal")
            self.stop_btn.config(state="disabled")

        # ── run control ────────────────────────────────────────
        def _start(self):
            if self.running:
                return
            raw = list(self.input_files)
            if not raw:
                typed = self.in_var.get().strip()
                if typed:
                    raw = [typed]
            if not raw:
                messagebox.showerror(
                    "No input",
                    "Pick a folder or file containing Markdown (or type a "
                    "path) first.")
                self.in_entry.focus_set()
                return
            expanded = expand_input_paths(raw)
            if not expanded:
                messagebox.showerror(
                    "No Markdown files",
                    "The selected path contains no readable Markdown files.")
                return
            self.input_files = expanded
            self._update_input_display()

            out = self.out_var.get().strip()
            if not out:
                messagebox.showerror("No output", "Specify an output file.")
                self.out_entry.focus_set()
                return
            tok = self.tok_var.get().strip()

            self.running = True
            self.cancel_event.clear()
            self._ok_count = self._err_count = 0
            self.start_btn.config(state="disabled")
            self.stop_btn.config(state="normal")
            self.open_btn.config(state="disabled")
            self.log.config(state="normal")
            self.log.delete("1.0", "end")
            self.log.config(state="disabled")
            self._clear_rows()
            self.notebook.select(0)
            threading.Thread(
                target=self._worker, args=(expanded, tok, self._report_paths()),
                daemon=True).start()

        def _stop(self):
            if not self.running:
                return
            self.cancel_event.set()
            self.stop_btn.config(state="disabled")
            self._set_status("Cancelling …")

        def _worker(self, inp, tok, out_paths):
            try:
                self._emit("status", "Checking token …")
                self._emit("log", "🔑 Checking token …")
                info = check_token(tok)
                if not info["ok"] and tok:
                    self._emit("log", f"❌ {info['message']}")
                    self._emit("status", "Token rejected by GitHub")
                    self._emit("dialog", "Invalid GitHub token",
                               info["message"])
                    return
                if tok and info["limit"]:
                    self._emit("log", f"✅ {info['message']} · "
                                      f"{info['limit']:,} requests/hour")
                elif tok:
                    self._emit("log", f"✅ {info['message']}")
                else:
                    self._emit("log", f"⚠  {info['message']} — this will be "
                                      f"slow for long lists")

                self._emit("log", f"📂 Reading {len(inp)} input file(s) …")
                repos = extract_repos(inp)
                self._emit("log", f"🔍 Found {len(repos)} unique GitHub repos")
                if not repos:
                    self._emit("status", "No GitHub URLs found in the input.")
                    self._emit("dialog", "Nothing to check",
                               "No github.com links were found in the selected "
                               "files.")
                    return

                workers = self.workers_var.get()
                self._emit("log", f"⚙  {workers} concurrent workers")
                self._emit("status", f"Checking {len(repos)} repositories …")
                results, errors, cancelled = process_repos(
                    repos, tok,
                    progress_cb=self._safe_progress,
                    log_cb=self._safe_log,
                    result_cb=self._safe_row,
                    cancel=self.cancel_event,
                    max_workers=workers,
                )
                if not results and not errors:
                    self._emit("status", "Nothing to report.")
                    return

                total = len(repos)
                for path in out_paths:
                    if path.endswith(".html"):
                        generate_html_report(results, errors, path,
                                             cancelled, total)
                    else:
                        generate_report(results, errors, path,
                                        cancelled, total)
                    self._emit("log", f"📝 Saved → {path}")
                self._emit("done", results, errors, cancelled, total)
            except Exception as exc:  # defensive: keep the UI alive
                self._emit("log", f"💥 ERROR: {exc}")
                self._emit("status", f"Error: {exc}")
            finally:
                self._emit("finish")

        def _on_close(self):
            self._alive = False
            self.cancel_event.set()
            try:
                self._save_config()
            except OSError:
                pass
            self.destroy()

    def run_gui() -> None:
        App().mainloop()

else:  # pragma: no cover - only runs where Tk is unavailable

    def run_gui() -> None:
        raise RuntimeError(
            "The GUI requires Tk (python3-tk). Install it, or use the "
            "command-line interface instead."
        )


if __name__ == "__main__":
    run_gui()
