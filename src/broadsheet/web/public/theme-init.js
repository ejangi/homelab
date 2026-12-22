(function () {
  try {
    var raw = localStorage.getItem("broadsheet_reader_prefs");
    if (raw) {
      var p = JSON.parse(raw);
      if (p && (p.theme === "light" || p.theme === "sepia" || p.theme === "dark")) {
        document.documentElement.dataset.theme = p.theme;
      }
    }
  } catch (e) {
    // ignore storage errors
  }
})();
