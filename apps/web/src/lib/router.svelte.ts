export const router = $state({
  path: window.location.pathname,
  search: window.location.search
});

export function navigate(to: string, replace = false): void {
  if (replace) window.history.replaceState(null, "", to);
  else window.history.pushState(null, "", to);
  const [pathPart, searchPart] = to.split("?");
  router.path = pathPart || "/";
  router.search = searchPart ? `?${searchPart}` : "";
}

window.addEventListener("popstate", () => {
  router.path = window.location.pathname;
  router.search = window.location.search;
});
