// ponytail: sphinx-rtd-theme has no language switcher, so we add one to the
// sidebar. Hosting-agnostic: the site root is derived from the theme's home
// link rather than assumed. Languages live in es/ and fr/ source trees.
document.addEventListener("DOMContentLoaded", function () {
  var langs = [["", "English"], ["es/", "Español"], ["fr/", "Français"]];

  var home = document.querySelector(".wy-side-nav-search a[href]");
  var search = document.querySelector(".wy-side-nav-search");
  if (!home || !search) return;

  // home link points at the master index (root); strip the filename to get root dir
  var root = new URL(home.getAttribute("href"), location.href).pathname.replace(/[^/]*$/, "");

  var rest = location.pathname.startsWith(root) ? location.pathname.slice(root.length) : "";
  var m = rest.match(/^(es|fr)\//);
  var page = m ? rest.slice(m[0].length) : rest; // page within its language tree
  var current = m ? m[1] + "/" : "";

  var select = document.createElement("select");
  select.style.cssText = "margin:8px 0;width:100%;color:#000;";
  langs.forEach(function (l) {
    var o = document.createElement("option");
    o.value = l[0];
    o.textContent = l[1];
    if (l[0] === current) o.selected = true;
    select.appendChild(o);
  });
  select.addEventListener("change", function () {
    location.href = root + select.value + page;
  });
  search.appendChild(select);
});
