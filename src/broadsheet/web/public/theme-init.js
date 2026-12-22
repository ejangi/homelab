(function () {
  var THEME_COLORS = {
    light: "#f6f5f2",
    sepia: "#f1e7d0",
    dark: "#0f1012",
  };
  try {
    var raw = localStorage.getItem("broadsheet_reader_prefs");
    if (raw) {
      var p = JSON.parse(raw);
      if (p && (p.theme === "light" || p.theme === "sepia" || p.theme === "dark")) {
        document.documentElement.dataset.theme = p.theme;
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) {
          meta.setAttribute("content", THEME_COLORS[p.theme]);
        }
      }
    }
  } catch (e) {
    // ignore storage errors
  }
})();
