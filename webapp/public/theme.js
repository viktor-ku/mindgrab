// Wears the theme this browser wore last before the page first paints, so a
// load never flashes the other one. It runs ahead of the app, which keeps
// the key up to date (src/theme.ts). With no theme remembered, the stylesheet
// follows the device.
try {
  var theme = localStorage.getItem("mindgrab/theme");
  if (theme === "light" || theme === "dark")
    document.documentElement.setAttribute("data-theme", theme);
} catch (_) {}
