"""Smoke test for the GUI logic using a minimal tkinter stub.

The real Tk isn't available headless, but we can still exercise the GUI's
pure logic and its event-queue -> model -> table pipeline by stubbing the Tk
widgets. This catches AttributeErrors and wiring mistakes in gui.py without a
display.
"""

import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone, timedelta
from pathlib import Path
from unittest import mock

# ── tkinter stub ──────────────────────────────────────────────
class _Var:
    def __init__(self, value=""):
        self._v = value
    def get(self):
        return self._v
    def set(self, v):
        self._v = v
    def trace_add(self, *a, **k):
        return "trace"


class _Widget:
    def __init__(self, *a, **k):
        self.master = None
        self._cfg = {}
    def pack(self, *a, **k): pass
    def grid(self, *a, **k): pass
    def place(self, *a, **k): pass
    def configure(self, *a, **k):
        if a and isinstance(a[0], dict):
            self._cfg.update(a[0])
        self._cfg.update(k)
    config = configure
    def cget(self, key):
        return self._cfg.get(key, "")
    def bind(self, *a, **k): pass
    def unbind(self, *a, **k): pass
    def after(self, *a, **k): return None
    def destroy(self): pass
    def focus_set(self): pass
    def select_range(self, *a, **k): pass
    def mainloop(self): pass
    def winfo_exists(self): return 1
    def option_add(self, *a, **k): pass
    def protocol(self, *a, **k): pass
    def title(self, *a, **k): pass
    def geometry(self, *a, **k): pass
    def minsize(self, *a, **k): pass
    def __setitem__(self, k, v): pass
    def __getitem__(self, k): return None
    # treeview
    def insert(self, *a, **k): return "iid"
    def delete(self, *a, **k): pass
    def get_children(self, *a, **k): return []
    def selection(self, *a, **k): return ()
    def selection_set(self, *a, **k): pass
    def see(self, *a, **k): pass
    def exists(self, *a, **k): return False
    def heading(self, *a, **k): pass
    def column(self, *a, **k): pass
    def yview(self, *a, **k): pass
    def xview(self, *a, **k): pass
    def index(self, *a, **k): return 0
    def state(self, *a, **k): return None
    # text
    def get(self, *a, **k): return ""
    def tag_config(self, *a, **k): pass
    def tag_configure(self, *a, **k): pass
    # progressbar / notebook
    def start(self, *a, **k): pass
    def stop(self, *a, **k): pass
    def add(self, *a, **k): pass
    def select(self, *a, **k): pass
    def set(self, *a, **k): pass
    def tk_popup(self, *a, **k): pass
    def add_command(self, *a, **k): pass


class _Tk(_Widget):
    pass


class _Style:
    def __init__(self, *a, **k): pass
    def theme_names(self): return ["alt", "default"]
    def theme_use(self, *a, **k): pass
    def theme_create(self, *a, **k): pass
    def configure(self, *a, **k): pass
    def map(self, *a, **k): pass


def _make_module(name, attrs):
    mod = type(sys)("tkinter" if name == "tkinter" else name)
    for k, v in attrs.items():
        setattr(mod, k, v)
    return mod


tk = _make_module("tkinter", {
    "Tk": _Tk, "Widget": _Widget, "Frame": _Widget, "Label": _Widget,
    "Button": _Widget, "Entry": _Widget, "Spinbox": _Widget,
    "LabelFrame": _Widget, "Scrollbar": _Widget, "Menu": _Widget,
    "StringVar": _Var, "IntVar": _Var, "BooleanVar": _Var, "TclError": Exception,
})
ttk = _make_module("tkinter.ttk", {
    "Frame": _Widget, "Label": _Widget, "Button": _Widget, "Entry": _Widget,
    "Spinbox": _Widget, "LabelFrame": _Widget, "Scrollbar": _Widget,
    "Notebook": _Widget, "Treeview": _Widget, "Progressbar": _Widget,
    "Combobox": _Widget, "Checkbutton": _Widget, "Radiobutton": _Widget,
    "Style": _Style,
})
filedialog = _make_module("tkinter.filedialog",
                          {"askdirectory": lambda *a, **k: "",
                           "asksaveasfilename": lambda *a, **k: "",
                           "askopenfilename": lambda *a, **k: ""})
messagebox = _make_module("tkinter.messagebox",
                          {"showerror": lambda *a, **k: None,
                           "showinfo": lambda *a, **k: None,
                           "showwarning": lambda *a, **k: None})
scrolledtext = _make_module("tkinter.scrolledtext", {"ScrolledText": _Widget})

for name, mod in [("tkinter", tk), ("tkinter.ttk", ttk),
                 ("tkinter.filedialog", filedialog),
                 ("tkinter.messagebox", messagebox),
                 ("tkinter.scrolledtext", scrolledtext)]:
    sys.modules[name] = mod

import webbrowser  # noqa: E402
webbrowser.open = lambda *a, **k: None

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import gui  # noqa: E402

NOW = datetime(2024, 6, 1, tzinfo=timezone.utc)


def _rec(name, days=None, archived=False, stars=0):
    now = datetime.now(timezone.utc)
    return {"name": name,
            "date": (now - timedelta(days=days)) if days is not None else None,
            "url": f"https://github.com/{name}", "archived": archived,
            "stars": stars}


class TestGuiSmoke(unittest.TestCase):
    def setUp(self):
        self.app = gui.App()

    def test_status_of_variants(self):
        self.assertEqual(self.app._status_of(_rec("o/a", days=10))[2], "Active")
        self.assertEqual(self.app._status_of(_rec("o/a", days=2000))[2], "Stale")
        self.assertEqual(self.app._status_of(_rec("o/a", days=5, archived=True))[2],
                         "Archived")
        self.assertEqual(self.app._status_of(_rec("o/a", days=None))[2], "Unknown")
        self.assertEqual(self.app._status_of({"name": "o/x", "error": "boom"})[2],
                         "Unreachable")

    def test_append_rows_updates_model(self):
        self.app._rows = []
        self.app._next_iid = 0
        self.app._ok_count = self.app._err_count = 0
        self.app._append_rows([_rec("o/a", days=10, stars=3),
                               {"name": "o/x", "error": "boom"}])
        self.assertEqual(len(self.app._rows), 2)
        self.assertEqual(self.app._ok_count, 1)
        self.assertEqual(self.app._err_count, 1)

    def test_filter_and_search(self):
        self.app._rows = []
        self.app._next_iid = 0
        self.app._append_rows([_rec("owner/active", days=10, stars=3),
                               _rec("owner/stale", days=2000, stars=1)])
        self.app.filter_var.set("Stale")
        visible = self.app._visible_rows()
        self.assertEqual(len(visible), 1)
        self.assertEqual(visible[0]["status"], "Stale")
        self.app.filter_var.set("All")
        self.app.search_var.set("stale")
        self.assertEqual(len(self.app._visible_rows()), 1)
        self.app.search_var.set("")

    def test_sort_by_stars(self):
        self.app._rows = []
        self.app._next_iid = 0
        self.app._append_rows([_rec("o/a", days=10, stars=3),
                               _rec("o/b", days=10, stars=99)])
        self.app._sort_col = "stars"
        self.app._sort_desc = True
        visible = self.app._visible_rows()
        self.assertEqual(visible[0]["stars"], 99)

    def test_pump_processes_events(self):
        self.app._rows = []
        self.app._next_iid = 0
        self.app._ok_count = self.app._err_count = 0
        self.app._emit("log", "hello")
        self.app._emit("status", "working")
        self.app._emit("result", _rec("o/a", days=10, stars=3))
        self.app._pump()
        self.assertEqual(len(self.app._rows), 1)

    def test_on_done_summary(self):
        results = [_rec("o/a", days=10, stars=3), _rec("o/b", days=2000, stars=1)]
        errors = [{"name": "o/x", "url": "https://github.com/o/x",
                   "error": "Not found"}]
        # Should not raise and should populate the summary label.
        self.app._on_done(results, errors, False, 3)
        self.assertIn("checked", self.app.summary_lbl.cget("text"))

    def test_worker_flow_with_mocked_processing(self):
        out = Path(tempfile.mktemp(suffix=".md"))
        self.app.out_var.set(str(out))
        self.app.fmt_var.set("both")
        self.app.tok_var.set("")
        self.app.input_files = []

        results = [_rec("o/a", days=10, stars=3),
                   _rec("o/b", days=2000, stars=1, archived=True),
                   _rec("o/c", days=None, stars=0)]
        errors = [{"name": "o/x", "url": "https://github.com/o/x",
                   "error": "Not found"}]

        def fake_process(repos, token, progress_cb=None, log_cb=None,
                         result_cb=None, cancel=None, max_workers=15,
                         max_retries=3):
            for r in results:
                if result_cb:
                    result_cb(r)
            for e in errors:
                if result_cb:
                    result_cb(e)
            if progress_cb:
                progress_cb(len(results) + len(errors), len(repos), {})
            if log_cb:
                log_cb("done")
            return results, errors, False

        with mock.patch("gui.check_token",
                        return_value={"ok": False, "level": "warn",
                                      "login": None, "limit": 60,
                                      "remaining": None,
                                      "message": "No token"}), \
             mock.patch("gui.process_repos", side_effect=fake_process), \
             mock.patch("gui.load_token", return_value=""):
            self.app._worker([__file__], "", self.app._report_paths())
        # Drain the event queue through the pump.
        for _ in range(5):
            self.app._pump()
        self.assertTrue(out.exists())
        self.assertTrue(out.with_suffix(".html").exists())


if __name__ == "__main__":
    unittest.main()
